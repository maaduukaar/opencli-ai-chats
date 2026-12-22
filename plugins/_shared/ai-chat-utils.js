import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Keep durations monotonic while retaining UTC timestamps for the run log.
export function responseClockMs() {
    return Math.round(performance.timeOrigin + performance.now());
}

export class ResponseObservation {
    text = '';
    stableCount = 0;
    idleSinceMs = null;
    sawGeneration = false;
    #progress = null;
    #progressAt = Date.now();
    #triedForeground = false;

    observe(text, generating, nowMs = responseClockMs()) {
        const unchanged = text && text === this.text;
        if (generating || (this.text && text && !unchanged)) this.sawGeneration = true;
        this.stableCount = unchanged ? this.stableCount + 1 : 0;
        if (!text || generating) this.idleSinceMs = null;
        else if (!unchanged || this.idleSinceMs === null) this.idleSinceMs = nowMs;
        this.text = text;
        return this.stableCount;
    }

    async wakeStalledTab(page, { progress, hidden }, now = Date.now()) {
        if (progress !== this.#progress) {
            this.#progress = progress;
            this.#progressAt = now;
        }
        if (!hidden || this.#triedForeground || now - this.#progressAt < 60_000) return null;
        this.#triedForeground = true;
        try {
            const focus = await withFocusLock(() => ensureTabFocused(page), { timeoutMs: 5_000 });
            return { phase: 'foreground_recovery', focus };
        } catch (error) {
            return { phase: 'foreground_recovery', error: error.message };
        }
    }
}

export function responseTiming(submittedAtMs, completedAtMs) {
    const sent = Number.isFinite(submittedAtMs);
    const finished = sent && Number.isFinite(completedAtMs) && completedAtMs >= submittedAtMs;
    return {
        submittedAt: sent ? new Date(submittedAtMs).toISOString() : null,
        completedAt: finished ? new Date(completedAtMs).toISOString() : null,
        responseTimeSec: finished ? Math.round((completedAtMs - submittedAtMs) / 1000) : null,
    };
}

export function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeBool(value, fallback = false) {
    if (typeof value === 'boolean') return value;
    if (value == null || value === '') return fallback;
    const s = String(value).trim().toLowerCase();
    if (['true', '1', 'yes', 'on', 'да'].includes(s)) return true;
    if (['false', '0', 'no', 'off', 'нет'].includes(s)) return false;
    return fallback;
}

export function isAllowedHost(rawUrl, allowedHosts) {
    try {
        const u = new URL(String(rawUrl || ''));
        const h = u.hostname.toLowerCase();
        return u.protocol === 'https:' && !u.username && !u.password && !u.port && allowedHosts.includes(h);
    } catch {
        return false;
    }
}

export function assertAllowedUrl(rawUrl, allowedHosts) {
    if (!isAllowedHost(rawUrl, allowedHosts)) {
        throw new Error(`Security error: URL "${rawUrl}" is not in allowed hosts [${allowedHosts.join(', ')}]`);
    }
}

/**
 * Parse --files argument into an array of resolved existing file paths.
 * Supports:
 * - JSON array string: '["a.docx","b.md"]'
 * - Semicolon-separated or pipe-separated paths: 'a.docx;b.md' or 'a.docx|b.md'
 * - Comma-separated paths (only splits if segments resolve or when no ;/| present)
 */
export function parseFileList(filesArg) {
    if (!filesArg) return [];
    const raw = String(filesArg).trim();
    if (!raw) return [];

    let items = [];
    if (raw.startsWith('[')) {
        try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.every(x => typeof x === 'string' && x.trim())) {
                if (parsed.length === 0) return [];
                items = parsed.map((x) => String(x || '').trim()).filter(Boolean);
            }
        } catch {
            // Reject malformed JSON instead of treating it as a file path.
        }
    }

    if (raw.startsWith('[') && !items.length) throw new Error('Invalid --files JSON array');
    if (items.length === 0) {
        if (raw.includes('|')) {
            items = raw.split('|').map((x) => x.trim()).filter(Boolean);
        } else if (raw.includes(';')) {
            items = raw.split(';').map((x) => x.trim()).filter(Boolean);
        } else if (raw.includes(',') && !fs.existsSync(path.resolve(raw))) {
            items = raw.split(',').map((x) => x.trim()).filter(Boolean);
        } else {
            items = [raw];
        }
    }

    if (items.length === 0) throw new Error('Expected at least one attachment path');
    const resolved = [];
    for (const item of items) {
        const abs = path.resolve(item);
        if (!fs.existsSync(abs)) {
            throw new Error(`File not found: ${abs}`);
        }
        const stat = fs.statSync(abs);
        if (!stat.isFile()) {
            throw new Error(`Path is not a file: ${abs}`);
        }
        if (resolved.includes(abs)) throw new Error('Duplicate attachment: ' + abs);
        resolved.push(abs);
    }
    return resolved;
}

/**
 * Resolve prompt text from a positional argument or --prompt-file.
 */
export function resolvePromptText(kwargs) {
    const pf = kwargs['prompt-file'] ?? kwargs.promptFile;
    if (pf) {
        const abs = path.resolve(String(pf));
        if (!fs.existsSync(abs)) {
            throw new Error(`Prompt file not found: ${abs}`);
        }
        const content = fs.readFileSync(abs, 'utf8').trim();
        if (!content) {
            throw new Error(`Prompt file is empty: ${abs}`);
        }
        return content;
    }
    const prompt = String(kwargs.prompt || '').trim();
    if (!prompt) {
        throw new Error('Supply a prompt or --prompt-file.');
    }
    return prompt;
}

export function inferMimeType(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    const map = {
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.doc': 'application/msword',
        '.md': 'text/markdown',
        '.txt': 'text/plain',
        '.pdf': 'application/pdf',
        '.html': 'text/html',
        '.htm': 'text/html',
        '.json': 'application/json',
        '.xml': 'application/xml',
        '.csv': 'text/csv',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
    };
    return map[ext] || 'application/octet-stream';
}

/**
 * Transfer a local file into window.__opencliFiles[slotId] in safe 256 KB base64 chunks
 * so large DOCX files (up to tens of MB) never hit eval/WebSocket payload limits.
 */
export async function stageFileInBrowser(page, filePath, slotId = 'default') {
    const abs = path.resolve(filePath);
    const bytes = fs.readFileSync(abs);
    const b64 = bytes.toString('base64');
    const chunkSize = 256 * 1024; // 256 KB base64 chars per eval
    const fileName = path.basename(abs);
    const mimeType = inferMimeType(abs);

    await page.evaluate(`(() => {
        window.__opencliFiles = window.__opencliFiles || {};
        window.__opencliFiles[${JSON.stringify(slotId)}] = { name: ${JSON.stringify(fileName)}, mime: ${JSON.stringify(mimeType)}, chunks: [] };
    })()`);

    for (let offset = 0; offset < b64.length; offset += chunkSize) {
        const chunk = b64.slice(offset, offset + chunkSize);
        await page.evaluate(`(() => {
            window.__opencliFiles[${JSON.stringify(slotId)}].chunks.push(${JSON.stringify(chunk)});
        })()`);
    }

    return { fileName, mimeType, sizeBytes: bytes.length };
}

/**
 * Attach staged files via either DragEvent('drop') on dropTargetSelector
 * or setting input[type=file].files + React/native change event.
 */
export async function attachStagedFiles(page, slotIds, options = {}) {
    const {
        mode = 'drop', // 'drop' | 'input' | 'auto'
        dropSelector = 'body',
        inputSelector = 'input[type="file"]',
    } = options;

    return await page.evaluateOnce(`(async () => {
        const slots = ${JSON.stringify(slotIds)};
        const dt = new DataTransfer();
        const names = [];
        for (const id of slots) {
            const entry = window.__opencliFiles && window.__opencliFiles[id];
            if (!entry) return { ok: false, reason: 'Missing staged file slot: ' + id };
            const b64 = entry.chunks.join('');
            const bin = atob(b64);
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            const file = new File([arr], entry.name, { type: entry.mime || 'application/octet-stream' });
            dt.items.add(file);
            names.push(entry.name);
            delete window.__opencliFiles[id];
        }

        const tryDrop = () => {
            const target = document.querySelector(${JSON.stringify(dropSelector)});
            if (!target) return { ok: false, reason: 'Drop target not found: ' + ${JSON.stringify(dropSelector)} };
            target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
            target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
            target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
            return { ok: true, method: 'drop', names };
        };

        const tryInput = () => {
            const inp = document.querySelector(${JSON.stringify(inputSelector)});
            if (!inp) return { ok: false, reason: 'File input not found: ' + ${JSON.stringify(inputSelector)} };
            inp.files = dt.files;
            const propsKey = Object.keys(inp).find((k) => k.startsWith('__reactProps$'));
            if (propsKey && typeof inp[propsKey].onChange === 'function') {
                inp[propsKey].onChange({
                    target: inp,
                    currentTarget: inp,
                    preventDefault: () => {},
                    stopPropagation: () => {},
                    persist: () => {},
                });
                return { ok: true, method: 'react-onChange', names };
            }
            inp.dispatchEvent(new Event('change', { bubbles: true }));
            return { ok: true, method: 'native-change', names };
        };

        if (${JSON.stringify(mode)} === 'drop') return tryDrop();
        if (${JSON.stringify(mode)} === 'input') return tryInput();
        const r = tryInput();
        if (r.ok) return r;
        return tryDrop();
    })()`);
}

/**
 * Save output text cleanly to disk (UTF-8 without BOM), creating parent directories.
 */
export function saveOutputText(outPath, content, replace = false) {
    const abs = path.resolve(String(outPath));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, String(content ?? ''), { encoding: 'utf8', flag: replace ? 'w' : 'wx', mode: 0o600 });
    return abs;
}

export function fencedBlocks(text) {
    const lines = /^([ \t]{0,3})(`{3,}|~{3,})([^\r\n]*)(?:\r?\n|$)/gm;
    const blocks = [];
    for (let m; (m = lines.exec(text));) {
        const close = new RegExp('^[ \\t]{0,3}' + m[2][0] + '{' + m[2].length + ',}[ \\t]*(?:\\r?\\n|$)', 'gm');
        close.lastIndex = lines.lastIndex;
        const end = close.exec(text);
        blocks.push({
            start: m.index, end: end ? close.lastIndex : text.length,
            body: text.slice(lines.lastIndex, end?.index ?? text.length).replace(/\r?\n$/, ''),
            closed: Boolean(end), lang: m[3].trim().toLowerCase(),
        });
        lines.lastIndex = end ? close.lastIndex : text.length;
        if (!end) break;
    }
    return blocks;
}

/**
 * Check if a markdown response looks truncated (e.g. unclosed fenced code block).
 */
export function detectLikelyTruncation(text) {
    const s = String(text || '').trim();
    if (!s) return { truncated: true, reason: 'empty_response' };
    if (fencedBlocks(s).some(block => !block.closed)) {
        return { truncated: true, reason: 'unclosed_code_fence' };
    }
    return { truncated: false, reason: null };
}

/**
 * Browser-side script snippet that detects CAPTCHA / anti-bot verification gates
 * (including Alibaba/Qwen Access Verification, Cloudflare Turnstile, SmartCaptcha, etc.)
 * without attempting to solve or bypass them.
 */
export const DETECT_CAPTCHA_JS = `(() => {
    const bodyText = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
    if (/access verification|verify that you are a real person|verify you are human|подтвердите,? что вы (не робот|человек)|пройдите проверку|checking your browser/i.test(bodyText)) {
        return { blocked: true, kind: 'captcha_text', detail: 'verification prompt' };
    }
    const selectors = [
        '.baxia-dialog',
        '#baxia-dialog-content',
        '#nc_1_wrapper',
        '.nc-container',
        'iframe[src*="captcha" i]',
        'iframe[src*="verify" i]',
        'iframe[src*="turnstile" i]',
        'iframe[src*="smartcaptcha" i]',
        'iframe[title*="captcha" i]',
        '[class*="captcha" i]:not(script):not(style)',
        '[id*="captcha" i]:not(script):not(style)'
    ];
    for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        if (r.width > 40 && r.height > 40 && style.display !== 'none' && style.visibility !== 'hidden') {
            return { blocked: true, kind: 'captcha_element', detail: sel };
        }
    }
    return { blocked: false };
})()`;

export async function assertNoCaptcha(page, siteLabel = 'Site') {
    const res = await page.evaluate(DETECT_CAPTCHA_JS);
    if (res?.blocked) {
        throw new Error(`${siteLabel} blocked by CAPTCHA / Access Verification (${res.kind}: ${res.detail}). Please solve it manually in the open Chrome tab and retry.`);
    }
}

export async function withRetry(asyncFn, retries = 2, delayMs = 1500) {
    let lastErr = null;
    for (let i = 0; i <= retries; i++) {
        try {
            return await asyncFn();
        } catch (err) {
            lastErr = err;
            if (i < retries) {
                await sleep(delayMs * 2 ** i);
            }
        }
    }
    throw lastErr;
}

export const DEFAULT_ASK_TIMEOUT_SEC = 900;
export const DEFAULT_CONTINUE_TIMEOUT_SEC = 420;
export const DEFAULT_READ_WAIT_TIMEOUT_SEC = 600;

/**
 * Budget remaining seconds inside the outer CLI `--timeout` deadline while keeping
 * a safety reserve so OpenCLI's `timeout + 30s` ceiling never kills the command
 * before we can collect diagnostics and the active chat URL.
 */
export function computeRemainingTimeoutSec(startedAtMs, totalTimeoutSec, reserveSec = 45, minSec = 15) {
    const elapsedSec = Math.floor((Date.now() - startedAtMs) / 1000);
    const remaining = Math.floor(Number(totalTimeoutSec) - elapsedSec);
    if (!(remaining > 0)) throw new Error('TIMEOUT: command budget exhausted');
    return Math.min(remaining, Math.max(minSec, remaining - reserveSec));
}

/**
 * Resolve and safely open a conversation URL/ID for `read` and `continue`,
 * waiting for composer readiness and initial assistant message hydration.
 */
export async function openConversationUrl(page, convArg, options) {
    const {
        baseUrl,
        allowedHosts,
        buildUrl,
        waitForComposerFn,
        hasContentExpr,
        waitContentMs = 12000,
    } = options;
    const raw = String(convArg || '').trim();
    if (!raw.startsWith('https://') && !/^[a-zA-Z0-9_-]+$/.test(raw)) {
        throw new Error('Expected an HTTPS chat URL or a single conversation ID');
    }
    const targetUrl = raw.startsWith('https://') ? raw.split(/[?#]/)[0] : buildUrl(raw, baseUrl);
    assertAllowedUrl(targetUrl, allowedHosts);
    if (!options.route.test(new URL(targetUrl).pathname)) throw new Error('Invalid conversation path');
    await page.goto(targetUrl);
    await waitForComposerFn(page, 15000);
    if (hasContentExpr) {
        const deadline = Date.now() + waitContentMs;
        while (!await page.evaluate(hasContentExpr)) {
            if (Date.now() >= deadline) throw new Error('EXTRACTION_ERROR: conversation did not load');
            await sleep(500);
        }
    }
    const actual = await page.evaluate('window.location.href');
    assertAllowedUrl(actual, allowedHosts);
    const route = url => new URL(url).pathname.replace(/\/$/, '');
    if (new URL(actual).origin !== new URL(targetUrl).origin || route(actual) !== route(targetUrl)) {
        throw new Error('EXTRACTION_ERROR: conversation redirected away from requested URL');
    }
    return targetUrl;
}

/**
 * Shared auto-continue loop bounded by the remaining command timeout budget.
 */
export async function runAutoContinueLoop(page, initialExtracted, opts) {
    const {
        autoContinue,
        maxContinues = 3,
        startedAt,
        timeoutSec,
        triggerContinueFn,
        extractFn,
        joiner = '\n\n',
    } = opts;

    let extracted = initialExtracted;
    const parts = [extracted];
    let continueCount = 0;
    let completedAtMs = opts.completedAtMs ?? null;

    while (autoContinue && extracted.needsContinue && continueCount < maxContinues) {
        if ((Date.now() - startedAt) / 1000 + 25 >= timeoutSec) break;
        continueCount++;
        const contRes = await triggerContinueFn(page, computeRemainingTimeoutSec(startedAt, timeoutSec, 20, 20));
        if (contRes.pending) return { pending: contRes.pending, continueCount, fullText: parts.map(part => part.text).join(joiner) };
        completedAtMs = contRes.completedAtMs ?? null;
        if (contRes.timedOut) throw new Error('TIMEOUT: continuation still generating; use read before any new request');
        const next = await extractFn(page);
        if (!next.text || next.text === extracted.text) { completedAtMs = null; break; }
        if (contRes.method === 'button' && next.text.startsWith(extracted.text)) parts[parts.length - 1] = next;
        else parts.push(next);
        // A continuation can close a fence opened in a previous bubble.
        const combined = parts.map(part => part.text).join(joiner);
        extracted = { ...next, needsContinue: Boolean(next.hasContinueBtn ||
            (next.needsContinue && next.truncationReason !== 'unclosed_code_fence') ||
            detectLikelyTruncation(combined).truncated) };
    }
    const fullText = parts.map(part => part.text).join(joiner);
    return { fullText, extracted, continueCount, completedAtMs: extracted.needsContinue ? null : completedAtMs };
}

// Embedded after a service has identified its enabled Send control as "button".
export const sendPointJs = `
    if (document.visibilityState !== 'visible' || !document.hasFocus()) return {focusLost:true};
    const rect = button.getBoundingClientRect();
    const x = Math.round(rect.x + rect.width / 2);
    const y = Math.round(rect.y + rect.height / 2);
    if (!rect.width || !rect.height || !button.contains(document.elementFromPoint(x, y))) return {ok:false};
    return {ok:true, x, y, time:performance.now()};
`;

export async function sendAtPoint(page, point) {
    try {
        await page.nativeClick(point.x, point.y);
    } catch (error) {
        throw new Error('SUBMIT_UNCONFIRMED: browser input failed: ' + error.message);
    }
}

const FOCUS_STATE_JS = '({url: location.href, vis: document.visibilityState, focused: document.hasFocus()})';

function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err?.code !== 'ESRCH';
    }
}

export async function withFocusLock(fn, opts = {}) {
    const lockPath = opts.lockPath || path.join(os.tmpdir(), 'opencli-ai-chats-focus.lock');
    const timeoutMs = Number(opts.timeoutMs ?? 60_000);
    const staleMs = Number(opts.staleMs ?? 90_000);
    const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const deadline = Date.now() + timeoutMs;

    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    let acquired = false;
    while (!acquired) {
        try {
            const fd = fs.openSync(lockPath, 'wx');
            try {
                fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }), 'utf8');
            } finally {
                fs.closeSync(fd);
            }
            acquired = true;
        } catch (err) {
            if (err?.code !== 'EEXIST') throw err;
            try {
                const raw = fs.readFileSync(lockPath, 'utf8');
                const meta = JSON.parse(raw);
                if (!isPidAlive(Number(meta?.pid))) {
                    fs.rmSync(lockPath, { force: true });
                    continue;
                }
            } catch {
                try {
                    const stat = fs.statSync(lockPath);
                    if (Date.now() - stat.mtimeMs > staleMs) {
                        fs.rmSync(lockPath, { force: true });
                        continue;
                    }
                } catch {
                    continue;
                }
            }
            if (Date.now() >= deadline) {
                throw new Error('TIMEOUT: timed out waiting for OpenCLI focus lock');
            }
            await sleep(250);
        }
    }

    try {
        return await fn();
    } finally {
        try {
            const raw = fs.readFileSync(lockPath, 'utf8');
            const meta = JSON.parse(raw);
            if (meta?.token === token) fs.rmSync(lockPath, { force: true });
        } catch {
            // already removed or unavailable
        }
    }
}

async function grantDocumentFocusOnVisibleTab(page) {
    if (typeof page.nativeClick !== 'function') return;
    await page.evaluate('window.focus?.()').catch(() => {});
    const pt = await page.evaluate(`(() => {
        if (typeof document.elementFromPoint !== 'function') return null;
        const w = window.innerWidth || 1000;
        const h = window.innerHeight || 700;
        const candidates = [
            [Math.round(w * 0.5), 4],
            [Math.round(w * 0.75), 4],
            [Math.round(w * 0.5), Math.max(8, h - 6)],
            [Math.max(8, w - 8), Math.round(h * 0.5)],
        ];
        const unsafe = 'a, button, input, textarea, select, [role="button"], [tabindex], nav, aside, [class*="sidebar"], [class*="menu"], [class*="settings"]';
        for (const [x, y] of candidates) {
            const el = document.elementFromPoint(x, y);
            if (el && ['BODY', 'MAIN', 'HTML'].includes(el.tagName) && !el.closest(unsafe)) return { x, y };
        }
        return null;
    })()`).catch(() => null);
    if (pt) {
        await page.nativeClick(pt.x, pt.y).catch(() => {});
    }
}

export async function ensureTabFocused(page) {
    const before = await page.evaluate(FOCUS_STATE_JS);
    const tabs = await page.tabs?.() ?? [];
    const id = page.getActivePage?.();
    const sameUrl = tabs.filter(tab => tab.url === before.url);
    const tab = id ? tabs.find(t => t.page === id) : sameUrl.length === 1 ? sameUrl[0] : tabs.length === 1 ? tabs[0] : null;
    if (tab && (!tab.active || before.vis !== 'visible')) await page.selectTab(tab.page);
    if (before.vis !== 'visible' || !before.focused) {
        await page.cdp?.('Page.bringToFront', {}).catch(() => {});
    }
    let after = await page.evaluate(FOCUS_STATE_JS);
    if (after.vis === 'visible' && !after.focused) {
        await grantDocumentFocusOnVisibleTab(page);
        await sleep(100);
        after = await page.evaluate(FOCUS_STATE_JS);
    }
    if ((after.vis !== 'visible' || !after.focused) && typeof page.session === 'string' && typeof page.tabs === 'function') {
        for (let attempt = 0; attempt < 3 && (after.vis !== 'visible' || !after.focused); attempt++) {
            if (after.vis !== 'visible') {
                await page.cdp?.('Page.bringToFront', {}).catch(() => {});
                const curTabs = await page.tabs?.().catch(() => []) ?? [];
                const activeId = page.getActivePage?.();
                const curTab = (activeId && curTabs.find(t => t.page === activeId)) || tab || curTabs.find(t => t.url === before.url);
                if (curTab?.page) await page.selectTab(curTab.page).catch(() => {});
            }
            for (let poll = 0; poll < 4; poll++) {
                await sleep(150);
                after = await page.evaluate(FOCUS_STATE_JS);
                if (after.vis === 'visible' && !after.focused) {
                    await grantDocumentFocusOnVisibleTab(page);
                    await sleep(100);
                    after = await page.evaluate(FOCUS_STATE_JS);
                }
                if (after.vis === 'visible' && after.focused) break;
            }
        }
    }
    const evidence = {before, after, page: tab?.page ?? id, windowId: tab?.windowId};
    if (after.vis !== 'visible' || !after.focused) throw new Error('FOCUS_REQUIRED: ' + JSON.stringify(evidence));
    return evidence;
}
