import { copyButtonText } from '../_shared/copy.js';
import { recordSubmit } from '../_shared/diagnostics.js';
import {
    sleep,
    ResponseObservation,
    assertAllowedUrl,
    isAllowedHost,
    stageFileInBrowser,
    attachStagedFiles,
    detectLikelyTruncation,
    assertNoCaptcha,
} from '../_shared/ai-chat-utils.js';

export const KIMI_HOST = 'www.kimi.ai';
export const KIMI_URL = 'https://www.kimi.ai/';
export const ALLOWED_KIMI_HOSTS = ['www.kimi.ai', 'kimi.ai'];

const EDITOR_SEL = 'div.chat-input-editor[contenteditable="true"][role="textbox"], [contenteditable="true"][role="textbox"]';
const FILE_INPUT_SEL = 'input.hidden-input[type="file"], input[type="file"]';

export async function ensureOnKimi(page, opts = {}) {
    const { forceNew = false } = opts;
    const curUrl = await page.evaluate('window.location.href').catch(() => '');
    const onKimi = isAllowedHost(curUrl, ALLOWED_KIMI_HOSTS);
    if (forceNew || !onKimi) {
        assertAllowedUrl(KIMI_URL, ALLOWED_KIMI_HOSTS);
        await page.goto(KIMI_URL);
        await waitForComposer(page, 15000);
        return;
    }
    await waitForComposer(page, 10000);
}

export async function waitForComposer(page, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        await assertNoCaptcha(page, 'Kimi');
        const ready = await page.evaluate(`(() => {
            const ed = document.querySelector(${JSON.stringify(EDITOR_SEL)});
            return Boolean(ed && ed.offsetParent !== null);
        })()`).catch(() => false);
        if (ready) return true;
        await sleep(350);
    }
    throw new Error('Kimi composer editor did not appear in time. Verify you are logged in to https://www.kimi.ai/.');
}

export async function startNewChat(page) {
    assertAllowedUrl(KIMI_URL, ALLOWED_KIMI_HOSTS);
    // Try clicking Kimi's New Chat button or navigating directly to root
    const clickedNew = await page.evaluate(`(() => {
        const cur = window.location.pathname;
        if (cur === '/' || cur === '') return false;
        const btn = Array.from(document.querySelectorAll('a, button, div[role="button"]')).find((el) => {
            const href = el.getAttribute('href') || '';
            const aria = el.getAttribute('aria-label') || '';
            const txt = (el.innerText || '').trim();
            return href === '/' || href.includes('new_chat') || /новый чат|new chat/i.test(aria + ' ' + txt);
        });
        if (btn) { btn.click(); return true; }
        return false;
    })()`).catch(() => false);

    if (!clickedNew) {
        await page.goto(KIMI_URL);
    }

    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
        const ok = await page.evaluate(`(() => {
            const ed = document.querySelector(${JSON.stringify(EDITOR_SEL)});
            const rows = document.querySelectorAll('.chat-content-item, .segment').length;
            const chips = document.querySelectorAll('.file-card-container').length;
            const onNewUrl = !window.location.pathname.includes('/chat/');
            return Boolean(ed && ed.offsetParent !== null) && rows === 0 && chips === 0 && onNewUrl;
        })()`).catch(() => false);
        if (ok) return true;
        await sleep(350);
    }
    await page.goto(KIMI_URL);
    await waitForComposer(page, 10000);
    return true;
}

export async function getKimiState(page) {
    return await page.evaluate(`(() => {
        const userEl = document.querySelector('.user-profile-trigger');
        const user = userEl ? (userEl.innerText || '').replace(/\\s+/g, ' ').trim() : '';
        const modelRaw = (document.querySelector('.current-model, .model-name')?.innerText || '').trim();
        const modelLines = modelRaw.split('\\n').map((s) => s.trim()).filter(Boolean);
        const userMsgs = document.querySelectorAll('.chat-content-item-user, .segment-user').length;
        const assistantMsgs = document.querySelectorAll('.chat-content-item-assistant, .segment-assistant').length;
        const stopIcon = document.querySelector('.send-button-container.stop, svg[name="Stop"]');
        const inputBarTxt = Array.from(document.querySelectorAll('.chat-input-bar'))
            .filter((el) => el.offsetParent !== null)
            .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())
            .filter((t) => /бесплатная квота|квота исчерпана|free quota|quota|исчерпан|лимит/i.test(t))[0] || '';
        return {
            url: window.location.href,
            title: document.title,
            loggedIn: Boolean(userEl && user && !/войти|login|sign in/i.test(user)),
            model: modelLines[0] || '',
            reasoning: modelLines[1] || '',
            hasComposer: Boolean(document.querySelector(${JSON.stringify(EDITOR_SEL)})),
            userMessages: userMsgs,
            assistantMessages: assistantMsgs,
            isGenerating: Boolean(stopIcon && stopIcon.offsetParent !== null),
            quotaError: inputBarTxt || '',
            attachmentsCount: document.querySelectorAll('.file-card-container').length,
            promptLen: (document.querySelector(${JSON.stringify(EDITOR_SEL)})?.innerText || '').trim().length,
        };
    })()`);
}

export async function listModels(page) {
    return await page.evaluate(`(async () => {
        const trigger = document.querySelector('.current-model, .model-name');
        if (!trigger) return [];
        trigger.click();
        await new Promise((r) => setTimeout(r, 450));
        const models = Array.from(document.querySelectorAll('.model-item')).map((item) => ({
            name: (item.querySelector('.model-name .name')?.innerText || '').trim(),
            description: (item.querySelector('.desc')?.innerText || '').trim(),
            selected: item.classList.contains('checked'),
        })).filter((m) => m.name);
        trigger.click();
        await new Promise((r) => setTimeout(r, 250));
        return models;
    })()`);
}

export async function detectAndDismissKimiModalError(page, dismiss = true) {
    return await page.evaluate(`(() => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [class*="modal"], [class*="Modal"], [class*="dialog"], [class*="Dialog"], [class*="popup"]'));
        for (const dlg of dialogs) {
            if (dlg.offsetParent === null) continue;
            const txt = (dlg.innerText || '').replace(/\\s+/g, ' ').trim();
            if (!txt) continue;
            if (/слишком много людей|приоритетную очередь|перейти на другой план|too many people|high demand|busy|rate limit|лимит|ошибка|exceeded/i.test(txt)) {
                if (${Boolean(dismiss)}) {
                    const okBtn = Array.from(dlg.querySelectorAll('button, [role="button"]'))
                        .find((b) => /^(понятно|закрыть|ок|ok|got it|close)$/i.test((b.innerText || '').trim()));
                    if (okBtn) okBtn.click();
                }
                return { hasError: true, message: txt };
            }
        }
        const bars = Array.from(document.querySelectorAll('.chat-input-bar, .chat-input-bar-content'))
            .filter((el) => el.offsetParent !== null)
            .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())
            .filter((t) => /бесплатная квота|квота исчерпана|free quota|quota exhausted|limit exhausted|достигнут лимит|исчерпан/i.test(t));
        if (bars.length > 0) {
            return { hasError: true, kind: 'quota', message: bars[0] };
        }
        const toasts = Array.from(document.querySelectorAll('[role="alert"], [class*="toast"], .kimi-message'))
            .filter((el) => el.offsetParent !== null)
            .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())
            .filter((t) => /слишком много|лимит|квота|ошибка|error|limit|quota|busy|перегруж/i.test(t));
        if (toasts.length > 0) {
            return { hasError: true, message: toasts.join(' | ') };
        }
        return { hasError: false, message: null };
    })()`).catch(() => ({ hasError: false, message: null }));
}

export async function selectModel(page, targetModel) {
    const requested = String(targetModel || '').trim();
    if (!requested) return { ok: true, skipped: true };

    const curState = await getKimiState(page);
    if ((curState.model || '').toLowerCase() === requested.toLowerCase()) {
        return { ok: true, model: curState.model, alreadySet: true };
    }

    const res = await page.evaluate(`(async () => {
        const want = ${JSON.stringify(requested)}.toLowerCase();
        const trigger = document.querySelector('.current-model, .model-name');
        if (!trigger) return { ok: false, reason: 'Kimi model trigger (.current-model) not found.' };
        trigger.click();
        await new Promise((r) => setTimeout(r, 450));
        const items = Array.from(document.querySelectorAll('.model-item'));
        const exact = items.find((item) => ((item.querySelector('.model-name .name')?.innerText || '').trim().toLowerCase() === want));
        if (!exact) {
            const avail = items.map((i) => (i.querySelector('.model-name .name')?.innerText || '').trim()).filter(Boolean);
            trigger.click();
            return { ok: false, reason: 'Model "' + ${JSON.stringify(requested)} + '" not found. Available: ' + avail.join(', ') };
        }
        exact.click();
        await new Promise((r) => setTimeout(r, 550));
        const raw = (document.querySelector('.current-model, .model-name')?.innerText || '').trim();
        const updated = raw.split('\\n').map((s) => s.trim()).filter(Boolean)[0] || '';
        return { ok: true, selected: updated };
    })()`);

    const modalCheck = await detectAndDismissKimiModalError(page, true);
    if (modalCheck.hasError) {
        throw new Error(`Kimi UI notice when selecting "${requested}": ${modalCheck.message}`);
    }

    if (!res?.ok) {
        throw new Error(res?.reason || `Failed to select Kimi model "${requested}"`);
    }
    if ((res.selected || '').toLowerCase() !== requested.toLowerCase()) {
        throw new Error(`Kimi model verification failed: requested "${requested}", actual "${res.selected || ''}"`);
    }
    return { ok: true, model: res.selected, alreadySet: false };
}

export async function attachFiles(page, filePaths) {
    if (!filePaths || filePaths.length === 0) {
        return { ok: true, attached: [], count: 0 };
    }

    const baselineCount = await page.evaluate(`document.querySelectorAll('.file-card-container').length`).catch(() => 0);

    const slotIds = [];
    const meta = [];
    for (let i = 0; i < filePaths.length; i++) {
        const slot = `kimi_${i}_${Date.now()}`;
        const info = await stageFileInBrowser(page, filePaths[i], slot);
        slotIds.push(slot);
        meta.push(info);
    }

    const res = await attachStagedFiles(page, slotIds, {
        mode: 'input',
        inputSelector: FILE_INPUT_SEL,
    });
    if (!res?.ok) {
        throw new Error(res?.reason || 'Failed to attach files to Kimi hidden input.');
    }

    const expectedTotal = baselineCount + filePaths.length;
    const deadline = Date.now() + 90000;
    let lastSnap = null;

    while (Date.now() < deadline) {
        await sleep(700);
        await assertNoCaptcha(page, 'Kimi');
        const modal = await detectAndDismissKimiModalError(page);
        if (modal.hasError) throw new Error(`Kimi upload blocked: ${modal.message}`);
        lastSnap = await page.evaluate(`(() => {
            const cards = Array.from(document.querySelectorAll('.file-card-container')).map((card) => {
                const name = (card.querySelector('.file-card-info-name')?.innerText || '').trim();
                const ext = (card.querySelector('.file-ext')?.innerText || '').trim();
                const full = (card.innerText || '').replace(/\\s+/g, ' ').trim();
                const isSuccess = card.classList.contains('success');
                const isErr = card.classList.contains('error') || card.classList.contains('fail') || /ошибка|error|fail|превышен|не поддерживается/i.test(full);
                return { name: ext ? name + '.' + ext.toLowerCase() : name, full, isSuccess, isErr };
            });
            const toasts = Array.from(document.querySelectorAll('[role="alert"], [class*="toast"], .kimi-message'))
                .map((e) => (e.innerText || '').trim())
                .filter((t) => /ошибка|error|fail|лимит|limit|размер|невозможно/i.test(t));
            return { cards, toasts };
        })()`);

        if (lastSnap?.toasts?.length > 0) {
            throw new Error(`Kimi upload error: ${lastSnap.toasts.join('; ')}`);
        }

        const cards = lastSnap?.cards || [];
        const errCards = cards.filter((c) => c.isErr);
        if (errCards.length > 0) {
            throw new Error(`Kimi rejected file(s): ${errCards.map((c) => c.full).join(' | ')}`);
        }

        if (cards.length >= expectedTotal && cards.every((c) => c.isSuccess)) {
            return {
                ok: true,
                count: meta.length,
                attached: meta.map((m) => m.fileName),
                cards,
            };
        }
    }

    throw new Error(`Timed out waiting for files to finish uploading in Kimi. Cards: ${JSON.stringify(lastSnap?.cards || [])}`);
}

export async function fillPrompt(page, promptText) {
    const prompt = String(promptText || '').trim();
    if (!prompt) throw new Error('Prompt cannot be empty.');

    const setRes = await page.evaluate(`(() => {
        const ed = document.querySelector(${JSON.stringify(EDITOR_SEL)});
        if (!ed) return { ok: false, reason: 'Kimi composer editor not found.' };
        ed.focus();
        document.execCommand('selectAll', false);
        document.execCommand('insertText', false, ${JSON.stringify(prompt)});
        ed.dispatchEvent(new Event('input', { bubbles: true }));
        return { ok: true, len: (ed.innerText || '').length };
    })()`);
    if (!setRes?.ok) {
        throw new Error(setRes?.reason || 'Failed to populate Kimi editor.');
    }
    return setRes;
}

export async function submitPrompt(page, promptText) {
    const beforeUsers = await page.evaluate(`document.querySelectorAll('.chat-content-item-user').length`).catch(() => 0);
    await fillPrompt(page, promptText);

    const sendDeadline = Date.now() + 15000;
    let submittedAtMs = null;
    while (Date.now() < sendDeadline) {
        const res = await page.evaluateOnce(`(() => {
            const btn = document.querySelector('.send-button-container');
            if (!btn || btn.offsetParent === null) return { ok: false };
            if (btn.classList.contains('disabled') || btn.getAttribute('aria-disabled') === 'true') return { ok: false };
            const r = btn.getBoundingClientRect();
            const opts = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
            const submittedAtMs = Math.round(performance.timeOrigin + performance.now());
            btn.dispatchEvent(new PointerEvent('pointerdown', opts));
            btn.dispatchEvent(new MouseEvent('mousedown', opts));
            btn.dispatchEvent(new PointerEvent('pointerup', opts));
            btn.dispatchEvent(new MouseEvent('mouseup', opts));
            btn.click();
            return { ok: true, submittedAtMs };
        })()`);
        if (res?.ok) {
            submittedAtMs = res.submittedAtMs;
            recordSubmit(page, {phase:'clicked', submittedAtMs});
            break;
        }
        await sleep(400);
    }

    if (submittedAtMs === null) {
        throw new Error('Kimi Send button did not become enabled.');
    }

    const verifyDeadline = Date.now() + 12000;
    while (Date.now() < verifyDeadline) {
        const modalErr = await detectAndDismissKimiModalError(page, true);
        if (modalErr.hasError) {
            throw new Error(`Kimi blocked submission: ${modalErr.message}`);
        }
        const count = await page.evaluate(`document.querySelectorAll('.chat-content-item-user').length`).catch(() => 0);
        if (count > beforeUsers) {
            recordSubmit(page, {phase: 'confirmed'});
            return { ok: true, submittedAtMs, userMessages: count };
        }
        await sleep(400);
    }

    throw new Error('Kimi Send clicked, but user turn did not appear within 12s.');
}

export async function detectKimiBusy(page) {
    return await page.evaluate(`(() => {
        const rows = Array.from(document.querySelectorAll('.chat-content-item-assistant'));
        const userRows = document.querySelectorAll('.chat-content-item-user').length;
        const last = rows[rows.length - 1];
        const stopEl = document.querySelector('.send-button-container.stop, svg[name="Stop"]');
        const isGenerating = Boolean(stopEl && stopEl.offsetParent !== null);
        const hasCopy = last ? Boolean(last.querySelector('.segment-assistant-actions-content svg[name="Copy"], .segment-assistant-actions svg[name="Copy"]')) : false;
        return {
            assistantCount: rows.length,
            userCount: userRows,
            hasCopyBtn: hasCopy,
            isGenerating,
            busy: isGenerating || (userRows > rows.length) || (rows.length > 0 && !hasCopy),
        };
    })()`).catch(() => ({ assistantCount: 0, userCount: 0, hasCopyBtn: false, isGenerating: false, busy: false }));
}

// Runs inside the browser for both polling and clipboard fallback.
function readKimiAnswer(message) {
    const clone = message.cloneNode(true);
    const controls = '.toolcall-container, [class*="think"], .segment-assistant-actions, .segment-assistant-actions-content, button, [role="button"]';
    clone.querySelectorAll(controls).forEach(el => el.remove());
    for (const pre of clone.querySelectorAll('pre')) {
        const text = (pre.querySelector('code') || pre).textContent;
        const marker = String.fromCharCode(96);
        const runs = text.match(new RegExp(marker + '+', 'g')) || [];
        const fence = marker.repeat(Math.max(3, ...runs.map(run => run.length + 1)));
        pre.replaceWith('\n' + fence + '\n' + text + '\n' + fence + '\n');
    }
    clone.querySelectorAll('br').forEach(el => el.replaceWith('\n'));
    clone.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, tr').forEach(el => el.append('\n'));
    return clone.textContent.trim();
}

export async function waitForResponse(page, baselineAssistantCount, timeoutSec = 900) {
    const deadline = Date.now() + timeoutSec * 1000;
    const startTime = Date.now();
    const observation = new ResponseObservation();
    let idleSamples = 0;

    while (Date.now() < deadline) {
        await sleep(2000);
        await assertNoCaptcha(page, 'Kimi');
        const modalErr = await detectAndDismissKimiModalError(page, true);
        if (modalErr.hasError) {
            throw new Error(`Kimi UI error during response: ${modalErr.message}`);
        }
        const snap = await page.evaluate(`(() => {
            ${readKimiAnswer.toString()}
            const rows = Array.from(document.querySelectorAll('.chat-content-item-assistant'));
            const last = rows[rows.length - 1];
            const stopEl = document.querySelector('.send-button-container.stop, svg[name="Stop"]');
            const isGenerating = Boolean(stopEl && stopEl.offsetParent !== null);
            const hasCopy = last ? Boolean(last.querySelector('.segment-assistant-actions-content svg[name="Copy"], .segment-assistant-actions svg[name="Copy"]')) : false;
            const editor = document.querySelector(${JSON.stringify(EDITOR_SEL)});
            const send = document.querySelector('.send-button-container');
            const composerIdle = Boolean(editor && editor.getClientRects().length && send && !send.classList.contains('stop'));
            const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
                if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
                const t = (b.innerText || '').trim().toLowerCase();
                return t === 'продолжить' || t === 'continue' || t === 'continue generating' || t === 'продолжить генерацию';
            });
            return {
                assistantCount: rows.length,
                text: last ? readKimiAnswer(last) : '',
                isGenerating,
                hasCopy,
                composerIdle,
                hasContinueBtn: Boolean(continueBtn),
            };
        })()`).catch(() => null);

        if (!snap) continue;
        if (snap.assistantCount <= baselineAssistantCount && !snap.isGenerating) continue;

        idleSamples = snap.isGenerating ? 0 : idleSamples + 1;
        const stableCount = Math.min(observation.observe(snap.text, snap.isGenerating), idleSamples - 1);

        if (snap.assistantCount > baselineAssistantCount && !snap.isGenerating && snap.text) {
            const answerReady = snap.hasCopy && stableCount >= 2;
            const idleWithAnswer = snap.composerIdle && stableCount >= 6;
            if (answerReady || idleWithAnswer) {
                return {
                    completed: true,
                    completedAtMs: observation.idleSinceMs,
                    sawGeneration: observation.sawGeneration,
                    elapsedSec: Math.round((Date.now() - startTime) / 1000),
                    hasCopyBtn: snap.hasCopy,
                    hasContinueBtn: snap.hasContinueBtn,
                };
            }
        }
    }

    return {
        completed: false,
        elapsedSec: Math.round((Date.now() - startTime) / 1000),
        timedOut: true,
    };
}

export async function extractLastAssistantResponse(page) {
    const res = await page.evaluate(`(async () => {
        ${readKimiAnswer.toString()}
        const rows = Array.from(document.querySelectorAll('.chat-content-item-assistant'));
        if (!rows.length) return { ok: false, reason: 'No Kimi assistant messages found.' };
        const last = rows[rows.length - 1];
        const footerSvgs = Array.from(last.querySelectorAll('.segment-assistant-actions-content svg[name="Copy"], .segment-assistant-actions svg[name="Copy"]'));
        const copySvg = footerSvgs.at(-1);
        const copyBtn = copySvg ? copySvg.closest('button, [role="button"], div') : null;

        ${copyButtonText.toString()}
        let copiedText = await copyButtonText(copyBtn);
        let copyMethod = 'dom';

        if (copiedText && copiedText.trim()) {
            copyMethod = 'clipboard-button';
        } else {
            copiedText = readKimiAnswer(last);
            copyMethod = 'dom-answer';
        }

        const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
            if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'продолжить' || t === 'continue' || t === 'continue generating' || t === 'продолжить генерацию';
        });

        const modelRaw = (document.querySelector('.current-model, .model-name')?.innerText || '').trim();
        const modelLines = modelRaw.split('\\n').map((s) => s.trim()).filter(Boolean);

        return {
            ok: true,
            text: copiedText,
            copyMethod,
            hasContinueBtn: Boolean(continueBtn),
            model: modelLines[0] || '',
            reasoning: modelLines[1] || '',
            url: window.location.href,
            assistantCount: rows.length,
        };
    })()`);

    if (!res?.ok) {
        throw new Error(res?.reason || 'Failed to read Kimi response.');
    }

    const trunc = detectLikelyTruncation(res.text);
    return {
        ...res,
        needsContinue: Boolean(res.hasContinueBtn || trunc.truncated),
        truncationReason: res.hasContinueBtn ? 'continue_button_visible' : trunc.reason,
    };
}

export async function triggerContinue(page, timeoutSec = 420) {
    const baseline = await page.evaluate(`document.querySelectorAll('.chat-content-item-assistant').length`).catch(() => 0);

    const clickedBtn = await page.evaluateOnce(`(() => {
        const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
            if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'продолжить' || t === 'continue' || t === 'continue generating' || t === 'продолжить генерацию';
        });
        if (continueBtn) { continueBtn.click(); return true; }
        return false;
    })()`);

    if (clickedBtn) {
        const waitRes = await waitForResponse(page, Math.max(0, baseline - 1), timeoutSec);
        return { method: 'button', ...waitRes };
    }

    await submitPrompt(page, 'Continue where you stopped, in the same language, without repeating earlier text.');
    const waitRes = await waitForResponse(page, baseline, timeoutSec);
    return { method: 'prompt', ...waitRes };
}
