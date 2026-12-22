import { copyButtonText } from '../_shared/copy.js';
import { recordSubmit } from '../_shared/diagnostics.js';
import {
    sleep,
    ResponseObservation,
    responseClockMs,
    assertAllowedUrl,
    isAllowedHost,
    stageFileInBrowser,
    attachStagedFiles,
    detectLikelyTruncation,
    assertNoCaptcha,
    ensureTabFocused,
    withFocusLock,
    sendPointJs,
    sendAtPoint,
} from '../_shared/ai-chat-utils.js';

export const DEEPSEEK_HOST = 'chat.deepseek.com';
export const DEEPSEEK_URL = 'https://chat.deepseek.com/';
export const ALLOWED_DEEPSEEK_HOSTS = ['chat.deepseek.com'];

const TEXTAREA_SEL = 'textarea[placeholder*="DeepSeek"]';
const SEND_BTN_SEL = 'div[role="button"].ds-button--primary, button.ds-button--primary';

const roleJs = `const isAssistant = m => {
            const role = m.closest('[data-message-author-role], [data-role]')?.dataset;
            if (role?.messageAuthorRole === 'user' || role?.role === 'user') return false;
            return role?.messageAuthorRole === 'assistant' || role?.role === 'assistant' ||
                Boolean(m.querySelector('.ds-markdown'));
        };`;

export async function ensureOnDeepSeek(page, opts = {}) {
    const { forceNew = false } = opts;
    const curUrl = await page.evaluate('window.location.href').catch(() => '');
    const onDs = isAllowedHost(curUrl, ALLOWED_DEEPSEEK_HOSTS);
    if (forceNew || !onDs) {
        assertAllowedUrl(DEEPSEEK_URL, ALLOWED_DEEPSEEK_HOSTS);
        await page.goto(DEEPSEEK_URL);
        await waitForComposer(page, 15000);
        return;
    }
    await waitForComposer(page, 10000);
}

export async function waitForComposer(page, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        await assertNoCaptcha(page, 'DeepSeek');
        const ready = await page.evaluate(`(() => {
            const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
            if (!ta || ta.offsetParent === null) return false;
            const toggles = document.querySelectorAll('.ds-toggle-button');
            if (toggles.length > 0) {
                return Array.from(toggles).some((t) => (t.textContent || t.innerText || '').trim().length > 0);
            }
            return true;
        })()`).catch(() => false);
        if (ready) return true;
        await sleep(350);
    }
    throw new Error('DeepSeek composer textarea did not appear in time. Verify you are logged in to https://chat.deepseek.com/.');
}

export async function startNewChat(page) {
    assertAllowedUrl(DEEPSEEK_URL, ALLOWED_DEEPSEEK_HOSTS);
    await page.goto(DEEPSEEK_URL);
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
        const ok = await page.evaluate(`(() => {
            const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
            const msgs = document.querySelectorAll('.ds-message').length;
            const chips = document.querySelectorAll('.ds-animated-size-item').length;
            return Boolean(ta && ta.offsetParent !== null) && msgs === 0 && chips === 0;
        })()`).catch(() => false);
        if (ok) return true;
        await sleep(350);
    }
    await waitForComposer(page, 10000);
    const remainingChips = await page.evaluate(`document.querySelectorAll('.ds-animated-size-item').length`).catch(() => 0);
    if (remainingChips > 0) {
        throw new Error(`DeepSeek composer still has ${remainingChips} leftover attachment(s) after starting a new chat.`);
    }
    return true;
}

export async function getDeepSeekState(page) {
    return await page.evaluate(`(() => {
        const toggles = Array.from(document.querySelectorAll('.ds-toggle-button')).map((el) => ({
            label: (el.textContent || el.innerText || '').trim(),
            selected: el.classList.contains('ds-toggle-button--selected'),
        }));
        const deepThink = toggles.find((t) => /глубокое мышление|deepthink/i.test(t.label));
        const search = toggles.find((t) => /умный поиск|search/i.test(t.label));
        const avatar = document.querySelector('img[src*="user-avatar"], [class*="avatar"]');
        ${roleJs}
        const msgs = document.querySelectorAll('.ds-message');
        const userMsgs = Array.from(msgs).filter((m) => !isAssistant(m)).length;
        const assistantMsgs = msgs.length - userMsgs;
        const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
        const sendBtn = document.querySelector(${JSON.stringify(SEND_BTN_SEL)});
        const chips = Array.from(document.querySelectorAll('.ds-animated-size-item')).map((e) => (e.innerText || '').replace(/\\s+/g, ' ').trim());
        return {
            url: window.location.href,
            title: document.title,
            loggedIn: Boolean(avatar),
            model: deepThink?.selected ? 'DeepThink' : 'Standard',
            isGenerating: Boolean(document.querySelector('[aria-label="Stop"], [aria-label="Остановить"], [data-testid="stop-button"]')),
            deepThink: Boolean(deepThink?.selected),
            search: Boolean(search?.selected),
            toggles,
            hasComposer: Boolean(ta),
            promptLen: ta ? (ta.value || '').length : -1,
            attachmentsCount: chips.length,
            attachments: chips,
            sendDisabled: sendBtn ? (sendBtn.disabled || sendBtn.getAttribute('aria-disabled') === 'true' || sendBtn.classList.contains('ds-button--disabled')) : null,
            userMessages: userMsgs,
            assistantMessages: assistantMsgs,
        };
    })()`);
}

export async function setToggleByPattern(page, kind, enabled) {
    const pattern = kind === 'think' ? 'глубокое мышление|deepthink' : 'умный поиск|search';
    const res = await page.evaluate(`(() => {
        const re = new RegExp(${JSON.stringify(pattern)}, 'i');
        const btn = Array.from(document.querySelectorAll('.ds-toggle-button')).find((el) => re.test((el.textContent || el.innerText || '').trim()));
        if (!btn) return { ok: false, reason: 'Toggle not found for ' + ${JSON.stringify(kind)} };
        const active = btn.classList.contains('ds-toggle-button--selected');
        if (Boolean(${Boolean(enabled)}) !== active) {
            btn.click();
        }
        return {
            ok: true,
            label: (btn.textContent || btn.innerText || '').trim(),
            selected: btn.classList.contains('ds-toggle-button--selected'),
            alreadySet: Boolean(${Boolean(enabled)}) === active,
        };
    })()`);
    if (!res?.ok) {
        throw new Error(res?.reason || `Failed to toggle ${kind}`);
    }
    const end = Date.now() + 3500;
    while (Date.now() < end) {
        const state = await getDeepSeekState(page);
        if ((kind === 'think' ? state.deepThink : state.search) === enabled) return res;
        await sleep(200);
    }
    throw new Error('MODE_UNVERIFIED: DeepSeek ' + kind);
}

export async function applyModelChoice(page, modelName, thinkFlag) {
    let wantThink = thinkFlag;
    if (modelName) {
        const m = String(modelName).trim().toLowerCase();
        if (['r1', 'deepseek-r1', 'deepthink', 'think', 'reasoning'].includes(m)) {
            wantThink = true;
        } else if (['v3', 'deepseek-v3', 'default', 'standard', 'chat'].includes(m)) {
            wantThink = false;
        } else {
            throw new Error(`Unsupported DeepSeek model "${modelName}". Use: standard or deepthink.`);
        }
    }
    if (typeof wantThink === 'boolean') {
        return await setToggleByPattern(page, 'think', wantThink);
    }
    return { ok: true, skipped: true };
}

export async function attachFiles(page, filePaths) {
    if (!filePaths || filePaths.length === 0) {
        return { ok: true, attached: [], count: 0 };
    }

    const baselineChips = await page.evaluate(`document.querySelectorAll('.ds-animated-size-item').length`).catch(() => 0);

    const slotIds = [];
    const meta = [];
    for (let i = 0; i < filePaths.length; i++) {
        const slot = `ds_${i}_${Date.now()}`;
        const info = await stageFileInBrowser(page, filePaths[i], slot);
        slotIds.push(slot);
        meta.push(info);
    }

    const res = await attachStagedFiles(page, slotIds, {
        mode: 'input',
        inputSelector: 'input[type="file"]',
    });
    if (!res?.ok) {
        throw new Error(res?.reason || 'Failed to attach files to DeepSeek input[type="file"].');
    }

    const expectedNames = meta.map((m) => m.fileName);
    const deadline = Date.now() + 90000;
    let lastSnap = null;

    while (Date.now() < deadline) {
        await sleep(700);
        await assertNoCaptcha(page, 'DeepSeek');
        lastSnap = await page.evaluate(`(() => {
            const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
            let root = ta ? ta.parentElement : null;
            for (let i = 0; i < 5 && root; i++) root = root.parentElement;
            const text = root ? (root.innerText || '') : document.body.innerText;
            const chips = root ? Array.from(root.querySelectorAll('.ds-animated-size-item')).map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim()) : [];
            const sendBtn = root ? root.querySelector(${JSON.stringify(SEND_BTN_SEL)}) : document.querySelector(${JSON.stringify(SEND_BTN_SEL)});
            const sendReady = Boolean(
                sendBtn
                && sendBtn.getAttribute('aria-disabled') !== 'true'
                && !sendBtn.disabled
                && !sendBtn.classList.contains('ds-button--disabled')
            );
            const hasSpin = root ? Boolean(root.querySelector('[class*="loading"], [class*="spinner"]')) : false;
            const errToast = Array.from(document.querySelectorAll('[role="alert"], .ds-toast, [class*="toast"]'))
                .map((e) => (e.innerText || '').trim())
                .filter((t) => /ошибка|error|fail|превышен|limit|не поддерживается|too large/i.test(t));
            return { text, chips, sendReady, hasSpin, errToast };
        })()`);

        if (lastSnap?.errToast?.length > 0) {
            throw new Error(`DeepSeek upload error: ${lastSnap.errToast.join('; ')}`);
        }

        const allVisible = (lastSnap?.chips?.length || 0) >= baselineChips + expectedNames.length
            && expectedNames.every((n) => (lastSnap?.text || '').includes(n));
        const hasChipError = (lastSnap?.chips || []).some((c) => /ошибка|failed|error|превышен|too large/i.test(c));
        if (hasChipError) {
            throw new Error(`DeepSeek rejected file(s): ${lastSnap.chips.join(' | ')}`);
        }

        if (allVisible && !lastSnap?.hasSpin && lastSnap?.sendReady) {
            await sleep(1000);
            return {
                ok: true,
                count: meta.length,
                attached: expectedNames,
                chips: lastSnap.chips,
            };
        }
    }

    throw new Error(`Timed out waiting for files to upload in DeepSeek. Expected: ${expectedNames.join(', ')}. Chips: ${JSON.stringify(lastSnap?.chips || [])}`);
}

export async function fillPrompt(page, promptText) {
    const prompt = String(promptText || '').trim();
    if (!prompt) throw new Error('Prompt cannot be empty.');

    const setRes = await page.evaluate(`(() => {
        const box = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
        if (!box) return { ok: false, reason: 'DeepSeek textarea not found.' };
        box.focus();
        if (box._valueTracker) {
            box._valueTracker.setValue('');
        }
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(box, ${JSON.stringify(prompt)});
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, len: box.value.length };
    })()`);
    if (!setRes?.ok) {
        throw new Error(setRes?.reason || 'Could not populate DeepSeek textarea.');
    }
    return { ok: true, len: setRes.len };
}

async function observeCompletion(page) {
    await page.evaluate(`(() => {
        const original = window.fetch;
        const observation = {status:0};
        function observer(...args) {
            const result = original.apply(this, args);
            const url = new URL(args[0]?.url || args[0], location.href);
            if (url.origin === location.origin && /\\/chat\\/completion$/.test(url.pathname)) {
                result.then(response => { observation.status = response.status; }, () => {});
            }
            return result;
        }
        observation.restore = () => { if (window.fetch === observer) window.fetch = original; };
        window.__opencliCompletion = observation;
        window.fetch = observer;
    })()`);
}

export async function submitPrompt(page, promptText) {
    return await withFocusLock(async () => {
        const focus = await ensureTabFocused(page);
        const before = await page.evaluate(`({count: document.querySelectorAll('.ds-message').length, url: location.href})`);
        await fillPrompt(page, promptText);
        await observeCompletion(page);
        try {
            const sendDeadline = Date.now() + 20000;
            let submittedAtMs = null;
            let clickTime;
            while (Date.now() < sendDeadline) {
                const res = await page.evaluate(`(() => {
                    const box = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
                    if (!box) return { ok: false };
                    let root = box.parentElement;
                    while (root && !root.querySelector(${JSON.stringify(SEND_BTN_SEL)})) root = root.parentElement;
                    if (!root) return { ok: false };
                    const btns = root.querySelectorAll(${JSON.stringify(SEND_BTN_SEL)});
                    const sendBtn = btns[btns.length - 1];
                    if (!sendBtn) return { ok: false };
                    if (sendBtn.getAttribute('aria-disabled') === 'true' || sendBtn.disabled || sendBtn.classList.contains('ds-button--disabled')) return { ok: false };
                    const button = sendBtn;
                    ${sendPointJs}
                })()`);
                if (res?.focusLost) throw new Error('FOCUS_REQUIRED: tab lost focus before Send');
                if (res?.ok) {
                    submittedAtMs = responseClockMs();
                    clickTime = res.time;
                    recordSubmit(page, {phase: 'clicked', submittedAtMs, focus});
                    await sendAtPoint(page, res);
                    break;
                }
                await sleep(500);
            }

            if (submittedAtMs === null) {
                throw new Error('DeepSeek Send button did not become enabled.');
            }

            const verifyDeadline = Date.now() + 45000;
            let snap;
            while (Date.now() < verifyDeadline) {
                const uiErr = await detectDeepSeekUiError(page);
                if (uiErr) throw new Error('DeepSeek UI error after Send: ' + uiErr);
                snap = await page.evaluate(`(() => {
                    const path = location.pathname;
                    const resources = performance.getEntriesByType('resource').filter(entry => {
                        const url = new URL(entry.name);
                        return entry.startTime >= ${clickTime} && url.origin === location.origin &&
                            /\\/chat\\/completion$/.test(url.pathname);
                    });
                    const box = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
                    const stop = document.querySelector('[aria-label="Stop"], [aria-label="Остановить"], [data-testid="stop-button"]');
                    return {count: document.querySelectorAll('.ds-message').length, url: location.href,
                        session: /^\\/a\\/chat\\/s\\/[^/]+\\/?$/.test(path),
                        cleared: Boolean(box && box.value === ''), stop: Boolean(stop?.getClientRects().length),
                        completion: (window.__opencliCompletion?.status >= 200 && window.__opencliCompletion.status < 300) ||
                            resources.some(e => e.responseStatus >= 200 && e.responseStatus < 300),
                        vis: document.visibilityState, focused: document.hasFocus()};
                })()`).catch(() => null);
                if (snap && (snap.count > before.count || (snap.session &&
                    ((snap.cleared && (snap.stop || snap.url !== before.url)) || snap.completion)))) {
                    recordSubmit(page, {phase:'confirmed', ...snap});
                    return {ok: true, submittedAtMs, ...snap};
                }
                await sleep(450);
            }
            throw new Error('SUBMIT_UNCONFIRMED: DeepSeek. ' + JSON.stringify(snap));
        } finally {
            await page.evaluate('window.__opencliCompletion?.restore()').catch(() => {});
        }
    });
}

export async function detectDeepSeekUiError(page) {
    return await page.evaluate(`(() => {
        const nodes = Array.from(document.querySelectorAll('[role="alert"], .ds-toast, [class*="toast"], [role="dialog"]'));
        for (const el of nodes) {
            if (el.offsetParent === null) continue;
            const txt = (el.innerText || '').replace(/\\s+/g, ' ').trim();
            if (!txt) continue;
            if (/сервер перегружен|слишком много|превышен|лимит|максимальное количество|ошибка|попробуйте позже|server is busy|too many|rate limit|file limit|exceeded/i.test(txt)) {
                return txt;
            }
        }
        return null;
    })()`).catch(() => null);
}

export async function detectDeepSeekBusy(page) {
    return await page.evaluate(`(() => {
        ${roleJs}
        const msgs = Array.from(document.querySelectorAll('.ds-message'));
        const userMsgs = msgs.filter((m) => !isAssistant(m)).length;
        const assistants = msgs.filter((m) => isAssistant(m));
        const last = msgs[msgs.length - 1];
        const isLastAssistant = last ? isAssistant(last) : false;
        const siblingFooter = last && last.nextElementSibling ? last.nextElementSibling : null;
        const footerBtns = siblingFooter ? siblingFooter.querySelectorAll('button, [role="button"]') : [];
        const hasCopyBtn = footerBtns.length > 0 && siblingFooter.offsetParent !== null;
        const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
        const sendBtn = document.querySelector(${JSON.stringify(SEND_BTN_SEL)});
        const taEmpty = ta ? !(ta.value || '').trim() : true;
        const stopBtnActive = Boolean(!hasCopyBtn && sendBtn && sendBtn.offsetParent !== null && taEmpty && !sendBtn.classList.contains('ds-button--disabled') && sendBtn.getAttribute('aria-disabled') !== 'true');
        const hasAnyConversation = userMsgs > 0 || assistants.length > 0;
        return {
            msgCount: msgs.length,
            assistantCount: assistants.length,
            userCount: userMsgs,
            hasCopyBtn,
            isGenerating: (hasAnyConversation && stopBtnActive) || (isLastAssistant && !hasCopyBtn) || (last && !isLastAssistant),
            busy: (hasAnyConversation && stopBtnActive) || (isLastAssistant && !hasCopyBtn) || (last && !isLastAssistant),
        };
    })()`).catch(() => ({ msgCount: 0, assistantCount: 0, userCount: 0, hasCopyBtn: false, isGenerating: false, busy: false }));
}

export async function waitForResponse(page, baselineMsgCount, timeoutSec = 900) {
    const deadline = Date.now() + timeoutSec * 1000;
    const startTime = Date.now();
    const observation = new ResponseObservation();

    while (Date.now() < deadline) {
        await sleep(2000);
        await assertNoCaptcha(page, 'DeepSeek');
        const uiErr = await detectDeepSeekUiError(page);
        if (uiErr) {
            throw new Error(`DeepSeek UI error: ${uiErr}`);
        }
        const snap = await page.evaluate(`(() => {
            ${roleJs}
        const msgs = Array.from(document.querySelectorAll('.ds-message'));
            const last = msgs[msgs.length - 1];
            const assistantTurn = last && isAssistant(last);
            const siblingFooter = last && last.nextElementSibling ? last.nextElementSibling : null;
            const footerBtns = siblingFooter ? siblingFooter.querySelectorAll('button, [role="button"]') : [];
            const hasCopyBtn = footerBtns.length > 0 && siblingFooter.offsetParent !== null;
            const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
            const sendBtn = document.querySelector(${JSON.stringify(SEND_BTN_SEL)});
            const taEmpty = ta ? !(ta.value || '').trim() : true;
            const stopBtnActive = Boolean(!hasCopyBtn && sendBtn && sendBtn.offsetParent !== null && taEmpty && !sendBtn.classList.contains('ds-button--disabled') && sendBtn.getAttribute('aria-disabled') !== 'true');
            const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
                if (b.offsetParent === null || b.closest('nav, aside, [class*="sidebar"], [role="dialog"], [aria-modal="true"]')) return false;
                const t = (b.innerText || '').trim().toLowerCase();
                return t === 'continue generating' || t === 'продолжить генерацию';
            });
            return {
                msgCount: msgs.length,
                isAssistant: assistantTurn,
                text: last ? Array.from(last.querySelectorAll('.ds-markdown'))
                    .filter(el => !el.closest('[class*="think"]'))
                    .map(el => el.innerText || '').join('\\n').trim() : '',
                hasCopyBtn,
                isGenerating: stopBtnActive,
                hasContinueBtn: Boolean(continueBtn),
            };
        })()`).catch(() => null);

        if (!snap) continue;
        if (snap.msgCount <= baselineMsgCount || !snap.isAssistant) continue;

        const stableCount = observation.observe(snap.text, snap.isGenerating);

        if (!snap.isGenerating && snap.text.length > 0) {
            if ((snap.hasCopyBtn && stableCount >= 2) || (!snap.hasCopyBtn && (snap.text.length >= 600 && stableCount >= 150))) {
                return {
                    completed: true,
                    completedAtMs: observation.idleSinceMs,
                    sawGeneration: observation.sawGeneration,
                    elapsedSec: Math.round((Date.now() - startTime) / 1000),
                    hasCopyBtn: snap.hasCopyBtn,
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
        ${roleJs}
        const msgs = Array.from(document.querySelectorAll('.ds-message'));
        const assistants = msgs.filter((m) => isAssistant(m));
        if (!assistants.length) return { ok: false, reason: 'No DeepSeek assistant messages found.' };
        const last = assistants[assistants.length - 1];
        const footer = last.nextElementSibling;
        const copyBtn = footer?.querySelector('[aria-label="Copy" i], [aria-label="Копировать" i], [title="Copy" i], [title="Копировать" i], [data-testid="copy-button"]');

        ${copyButtonText.toString()}
        let copiedText = await copyButtonText(copyBtn);
        let copyMethod = 'dom';

        if (copiedText && copiedText.trim()) {
            copyMethod = 'clipboard-button';
        } else {
            const mds = Array.from(last.querySelectorAll('.ds-markdown'))
                .filter((el) => !el.classList.contains('ds-markdown--think') && !el.closest('[class*="think"]'));
            copiedText = mds.length > 0
                ? mds.map((el) => (el.innerText || '').trim()).join('\\n\\n')
                : '';
        }

        const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
            if (b.offsetParent === null || b.closest('nav, aside, [class*="sidebar"], [role="dialog"], [aria-modal="true"]')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'continue generating' || t === 'продолжить генерацию';
        });

        const deepThinkBtn = Array.from(document.querySelectorAll('.ds-toggle-button')).find((el) => /глубокое мышление|deepthink/i.test(el.textContent || el.innerText || ''));
        const searchBtn = Array.from(document.querySelectorAll('.ds-toggle-button')).find((el) => /умный поиск|search/i.test(el.textContent || el.innerText || ''));
        const hasThinkBlock = Boolean(last.querySelector('.ds-markdown--think, [class*="think-content"], [class*="ds-think"]'));
        const isDeepThink = Boolean(deepThinkBtn?.classList.contains('ds-toggle-button--selected')) || hasThinkBlock;

        return {
            ok: true,
            text: copiedText,
            copyMethod,
            hasContinueBtn: Boolean(continueBtn),
            model: isDeepThink ? 'DeepThink' : 'Standard',
            deepThink: isDeepThink,
            hasThinkBlock,
            search: Boolean(searchBtn?.classList.contains('ds-toggle-button--selected')),
            url: window.location.href,
            assistantCount: assistants.length,
        };
    })()`);

    if (!res?.ok || !res.text?.trim()) {
        throw new Error(res?.reason || 'EXTRACTION_ERROR: no final DeepSeek answer');
    }

    const trunc = detectLikelyTruncation(res.text);
    return {
        ...res,
        needsContinue: Boolean(res.hasContinueBtn || trunc.truncated),
        truncationReason: res.hasContinueBtn ? 'continue_button_visible' : trunc.reason,
    };
}

export async function triggerContinue(page, timeoutSec = 420) {
    const baselineCount = await page.evaluate(`document.querySelectorAll('.ds-message').length`).catch(() => 0);

    const clickedBtn = await page.evaluateOnce(`(() => {
        const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
            if (b.offsetParent === null || b.closest('nav, aside, [class*="sidebar"], [role="dialog"], [aria-modal="true"]')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'continue generating' || t === 'продолжить генерацию';
        });
        if (continueBtn) { continueBtn.click(); return true; }
        return false;
    })()`);

    if (clickedBtn) {
        const waitRes = await waitForResponse(page, Math.max(0, baselineCount - 1), timeoutSec);
        return { method: 'button', ...waitRes };
    }

    await submitPrompt(page, 'Continue where you stopped, in the same language, without repeating earlier text.');
    const waitRes = await waitForResponse(page, baselineCount, timeoutSec);
    return { method: 'prompt', ...waitRes };
}
