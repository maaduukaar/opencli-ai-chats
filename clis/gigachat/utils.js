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

export const GIGA_HOST = 'giga.chat';
export const GIGA_URL = 'https://giga.chat/';
export const ALLOWED_GIGA_HOSTS = ['giga.chat'];

const TEXTAREA_SEL = 'textarea#chat-input-textarea, textarea[placeholder*="ГигаЧат"]';
const DOC_INPUT_SEL = 'input[type="file"][accept*=".docx"]';
const SEND_BTN_SEL = 'button[data-da_name="InputSubmitButton"], button[aria-label="Отправить"]';

export async function ensureOnGigaChat(page, opts = {}) {
    const { forceNew = false } = opts;
    const curUrl = await page.evaluate('window.location.href').catch(() => '');
    const onGiga = isAllowedHost(curUrl, ALLOWED_GIGA_HOSTS);
    if (forceNew || !onGiga) {
        assertAllowedUrl(GIGA_URL, ALLOWED_GIGA_HOSTS);
        await page.goto(GIGA_URL);
        await waitForComposer(page, 15000);
        return;
    }
    await waitForComposer(page, 10000);
}

export async function waitForComposer(page, timeoutMs = 25000) {
    const deadline = Date.now() + timeoutMs;
    let retriedNav = false;
    while (Date.now() < deadline) {
        await assertNoCaptcha(page, 'GigaChat');
        await checkConsent(page);
        const snap = await page.evaluate(`(() => {
            const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
            const body = (document.body?.innerText || '');
            const needsAuth = /войдите, чтобы продолжить|войти по сбер id/i.test(body);
            if (!ta) return { ready: false, needsAuth, url: window.location.href };
            const r = ta.getBoundingClientRect();
            return { ready: ta.offsetParent !== null || (r.width > 0 && r.height > 0), needsAuth, url: window.location.href };
        })()`).catch(() => null);
        if (snap?.ready) return true;
        if (snap?.needsAuth) {
            throw new Error('GigaChat requires login ("Войдите, чтобы продолжить использовать ГигаЧат"). Please log in at https://giga.chat/ in Chrome.');
        }
        if (!retriedNav && Date.now() + timeoutMs / 2 > deadline) {
            retriedNav = true;
            await page.goto(GIGA_URL).catch(() => {});
        }
        await sleep(500);
    }
    const diag = await page.evaluate(`({ url: window.location.href })`).catch(() => ({}));
    throw new Error(`GigaChat composer textarea did not appear in time. URL=${diag.url || ''}`);
}

export async function startNewChat(page) {
    assertAllowedUrl(GIGA_URL, ALLOWED_GIGA_HOSTS);
    await checkConsent(page);
    await page.goto(GIGA_URL);
    await waitForComposer(page, 15000);
    return true;
}

export async function getGigaChatState(page) {
    return await page.evaluate(`(() => {
        const profileEl = document.querySelector('a[href="/profile"], [class*="ProfileLink-styled__ProfileName"]');
        const fastBtn = document.querySelector('button[data-da_name="PromptFormInputModeGigaButton"]');
        const reasonBtn = document.querySelector('button[data-da_name="PromptFormInputModeReasoningButton"]');
        const fastChecked = fastBtn?.getAttribute('aria-checked') === 'true';
        const reasonChecked = reasonBtn?.getAttribute('aria-checked') === 'true';
        const mode = reasonChecked ? 'Продуманный ответ' : (fastChecked ? 'Быстрый ответ' : '');
        const userMsgs = document.querySelectorAll('[class*="MessageItem-styled__UserRow"]').length;
        const assistantMsgs = document.querySelectorAll('[class*="MessageItem-styled__AssistantRow"]').length;
        const stopBtn = document.querySelector('button[data-da_name*="Stop"], button[aria-label*="Остановить"], button[aria-label*="Stop"]');
        const docInp = document.querySelector(${JSON.stringify(DOC_INPUT_SEL)});
        const attachments = Array.from(document.querySelectorAll('[data-attachment-id]')).map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim());
        return {
            url: window.location.href,
            title: document.title,
            loggedIn: Boolean(profileEl) || !document.body.innerText.includes('Войти по Сбер ID'),
            mode,
            fastChecked,
            reasoningChecked: reasonChecked,
            hasComposer: Boolean(document.querySelector(${JSON.stringify(TEXTAREA_SEL)})),
            promptLen: (document.querySelector(${JSON.stringify(TEXTAREA_SEL)})?.value || '').length,
            docInputDisabled: Boolean(docInp && docInp.disabled),
            attachmentsCount: attachments.length,
            attachments,
            userMessages: userMsgs,
            assistantMessages: assistantMsgs,
            isGenerating: Boolean(stopBtn && stopBtn.offsetParent !== null),
        };
    })()`);
}

export async function selectMode(page, modeArg, options = {}) {
    if (!modeArg) return { ok: true, skipped: true };
    const { verifyOnly = false } = options;
    const raw = String(modeArg).trim().toLowerCase();
    let targetDa = '';
    let label = '';
    if (['fast', 'быстрый', 'быстрый ответ', 'giga', 'gigachat', 'standard'].includes(raw)) {
        targetDa = 'PromptFormInputModeGigaButton';
        label = 'Быстрый ответ';
    } else if (['reasoning', 'think', 'продуманный', 'продуманный ответ', 'thinking', 'deep'].includes(raw)) {
        targetDa = 'PromptFormInputModeReasoningButton';
        label = 'Продуманный ответ';
    } else {
        throw new Error(`Unsupported GigaChat mode "${modeArg}". Use: "Быстрый ответ" (fast) or "Продуманный ответ" (reasoning).`);
    }

    if (verifyOnly) {
        if ((await getGigaChatState(page)).mode !== label) throw new Error('GigaChat active conversation mode differs from ' + label);
        return {ok:true, alreadySet:true, mode:label};
    }
    const res = await page.evaluateOnce(`(() => {
        const btn = document.querySelector('button[data-da_name="' + ${JSON.stringify(targetDa)} + '"]');
        if (!btn) return { ok: false, missing: true, reason: 'Mode button not found: ' + ${JSON.stringify(targetDa)} };
        const already = btn.getAttribute('aria-checked') === 'true';
        if (!already) btn.click();
        return {
            ok: true,
            mode: ${JSON.stringify(label)},
            alreadySet: already,
            checked: btn.getAttribute('aria-checked') === 'true',
        };
    })()`);

    if (!res?.ok) {
        throw new Error(res?.reason || `Failed to select GigaChat mode "${label}"`);
    }
    const end = Date.now() + 3500;
    while (Date.now() < end) {
        if ((await getGigaChatState(page)).mode === label) return {...res, checked:true};
        await sleep(200);
    }
    throw new Error('GigaChat mode verification failed: ' + label);
}

export async function checkConsent(page) {
    const required = await page.evaluate(`(() => {
        const dialogs = document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="Modal"], [class*="modal"]');
        const agreement = /пользовательское соглашение|user agreement|terms of use/i;
        return Array.from(dialogs).some(el => el.getClientRects().length && agreement.test(el.innerText))
            || (agreement.test(document.body.innerText) && !!document.querySelector('input[type="checkbox"]'));
    })()`);
    if (required) throw new Error('CONSENT_REQUIRED: review the file agreement yourself in GigaChat.');
}

export async function attachFiles(page, filePaths) {
    await checkConsent(page);
    if (filePaths?.length > 2) throw new Error('UPLOAD_ERROR: GigaChat accepts at most two attachments');
    if (!filePaths || filePaths.length === 0) {
        return { ok: true, attached: [], count: 0 };
    }

    const attached = [];
    let lastItems = [];

    for (let i = 0; i < filePaths.length; i++) {
        let preCheck = null;
        const inpDeadline = Date.now() + 6000;
        while (Date.now() < inpDeadline) {
            preCheck = await page.evaluate(`(() => {
                const inp = document.querySelector(${JSON.stringify(DOC_INPUT_SEL)});
                const plusBtn = document.querySelector('button[data-da_name="ChatInputPlusButton"]');
                const toastText = Array.from(document.querySelectorAll('#_rht_toaster div, [role="alert"]'))
                    .filter((el) => el.offsetParent !== null)
                    .map((el) => (el.innerText || '').trim())
                    .join(' ');
                const maxMsg = /загружено максимальное количество файлов|достигнут лимит файлов/i.test(toastText);
                return {
                    hasInp: Boolean(inp),
                    inpDisabled: Boolean(inp && inp.disabled),
                    plusDisabled: Boolean(plusBtn && (plusBtn.disabled || plusBtn.getAttribute('aria-disabled') === 'true')),
                    maxMsg,
                    curCount: document.querySelectorAll('[data-attachment-id]').length,
                };
            })()`);
            if (preCheck.hasInp || preCheck.maxMsg) break;
            await sleep(400);
        }
        if (preCheck.maxMsg || preCheck.inpDisabled || preCheck.plusDisabled || !preCheck.hasInp) {
            const slotName = filePaths[i].split(/[\\/]/).pop();
            throw new Error(`GigaChat file upload limit reached after ${attached.length} file(s) (cannot attach "${slotName}": ${preCheck.maxMsg ? 'Добавлено максимальное количество файлов' : 'file input unavailable/disabled'}).`);
        }
        const curBaseline = preCheck.curCount || 0;
        const slot = `giga_${i}_${Date.now()}`;
        const info = await stageFileInBrowser(page, filePaths[i], slot);

        const res = await attachStagedFiles(page, [slot], {
            mode: 'input',
            inputSelector: DOC_INPUT_SEL,
        });
        if (!res?.ok) {
            throw new Error(res?.reason || `Failed to attach ${info.fileName} to GigaChat document input.`);
        }

        await sleep(700);
        await checkConsent(page);

        const expectedTotal = curBaseline + 1;
        const deadline = Date.now() + 45000;
        let doneThis = false;

        while (Date.now() < deadline) {
            await sleep(600);
            await assertNoCaptcha(page, 'GigaChat');
            await checkConsent(page);

            const snap = await page.evaluate(`(() => {
                const items = Array.from(document.querySelectorAll('[data-attachment-id]')).map((el) => {
                    const text = (el.innerText || '').replace(/\\s+/g, ' ').trim();
                    const loading = Boolean(el.querySelector('[role="progressbar"]'));
                    const hasErr = /ошибка|не удалось|error|failed|превышен|слишком большой|не поддерживается/i.test(text);
                    return { id: el.getAttribute('data-attachment-id'), text, loading, hasErr };
                });
                const toasts = Array.from(document.querySelectorAll('#_rht_toaster div, [role="alert"]'))
                    .filter((e) => {
                        const cs = window.getComputedStyle(e);
                        return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0;
                    })
                    .map((e) => (e.innerText || '').trim())
                    .filter(Boolean);
                const modalText = Array.from(document.querySelectorAll('[role="dialog"], [class*="Modal"]'))
                    .filter((e) => {
                        const cs = window.getComputedStyle(e);
                        return e.offsetParent !== null && cs.display !== 'none' && cs.visibility !== 'hidden';
                    })
                    .map((e) => (e.innerText || '').trim())
                    .filter(Boolean);
                return { items, toasts, modalText };
            })()`);

            lastItems = snap?.items || [];
            const allAlerts = [...(snap?.toasts || []), ...(snap?.modalText || [])];
            const errToasts = allAlerts.filter((t) => /загружено максимальное количество файлов|максимальное количество файлов|ошибка|error|fail|лимит|limit|размер|невозможно|не удалось|превышен|максимум|более/i.test(t));
            if (errToasts.length > 0) {
                throw new Error(`GigaChat upload rejected after ${attached.length} file(s) (${info.fileName}): ${Array.from(new Set(errToasts)).join(' | ')}`);
            }

            const errItems = lastItems.filter((c) => c.hasErr);
            if (errItems.length > 0) {
                throw new Error(`GigaChat rejected file ${info.fileName}: ${errItems.map((c) => c.text).join(' | ')}`);
            }

            if (lastItems.length >= expectedTotal && lastItems.every((c) => !c.loading)) {
                attached.push(info.fileName);
                doneThis = true;
                break;
            }
        }

        if (!doneThis) {
            throw new Error(`Timed out waiting for file ${info.fileName} (${i + 1}/${filePaths.length}) in GigaChat. Attached so far: ${JSON.stringify(lastItems)}`);
        }
    }

    return {
        ok: true,
        count: attached.length,
        attached,
        items: lastItems,
    };
}

export async function fillPrompt(page, promptText) {
    await checkConsent(page);
    const prompt = String(promptText || '').trim();
    if (!prompt) throw new Error('Prompt cannot be empty.');

    const setRes = await page.evaluate(`(() => {
        const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
        if (!ta) return { ok: false, reason: 'GigaChat textarea not found.' };
        ta.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, ${JSON.stringify(prompt)});
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return { ok: true, len: ta.value.length };
    })()`);
    if (!setRes?.ok) {
        throw new Error(setRes?.reason || 'Failed to populate GigaChat textarea.');
    }
    return setRes;
}

export async function submitPrompt(page, promptText) {
    await checkConsent(page);
    const beforeUsers = await page.evaluate(`document.querySelectorAll('[class*="MessageItem-styled__UserRow"]').length`).catch(() => 0);
    await fillPrompt(page, promptText);

    const sendDeadline = Date.now() + 20000;
    let submittedAtMs = null;
    while (Date.now() < sendDeadline) {
        const res = await page.evaluateOnce(`(() => {
            const btn = document.querySelector(${JSON.stringify(SEND_BTN_SEL)});
            if (!btn || btn.offsetParent === null) return { ok: false };
            if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return { ok: false };
            const submittedAtMs = Math.round(performance.timeOrigin + performance.now());
            btn.click();
            return { ok: true, submittedAtMs };
        })()`);
        if (res?.ok) {
            submittedAtMs = res.submittedAtMs;
            recordSubmit(page, {phase:'clicked', submittedAtMs});
            break;
        }
        await sleep(500);
    }

    if (submittedAtMs === null) {
        throw new Error('GigaChat Send button did not become enabled.');
    }

    const verifyDeadline = Date.now() + 12000;
    while (Date.now() < verifyDeadline) {
        const userCount = await page.evaluate(`document.querySelectorAll('[class*="MessageItem-styled__UserRow"]').length`).catch(() => 0);
        if (userCount > beforeUsers) {
            recordSubmit(page, {phase: 'confirmed'});
            return { ok: true, submittedAtMs, userMessages: userCount };
        }
        await sleep(400);
    }

    throw new Error('GigaChat Send clicked, but user message row did not appear within 12s.');
}

export async function detectGigaChatUiError(page) {
    return await page.evaluate(`(() => {
        const nodes = Array.from(document.querySelectorAll('#_rht_toaster div, [role="alert"], [role="dialog"]'));
        for (const el of nodes) {
            if (el.offsetParent === null) continue;
            const txt = (el.innerText || '').replace(/\\s+/g, ' ').trim();
            if (!txt) continue;
            if (/максимальное количество|слишком много|лимит|ошибка|попробуйте позже|не удалось|превышен/i.test(txt)) {
                return txt;
            }
        }
        return null;
    })()`).catch(() => null);
}

export async function detectGigaChatBusy(page) {
    return await page.evaluate(`(() => {
        const rows = Array.from(document.querySelectorAll('[class*="MessageItem-styled__AssistantRow"]'));
        const userRows = document.querySelectorAll('[class*="MessageItem-styled__UserRow"]').length;
        const last = rows[rows.length - 1];
        const copyBtn = last ? last.querySelector('button[data-da_name="MessageCopyButton"]') : null;
        const hasCopyBtn = Boolean(copyBtn && copyBtn.offsetParent !== null);
        const stopBtn = document.querySelector('button[data-da_name*="Stop"], button[aria-label*="Остановить"], button[aria-label*="Stop"]');
        const isGenerating = Boolean(stopBtn && stopBtn.offsetParent !== null);
        return {
            assistantCount: rows.length,
            userCount: userRows,
            hasCopyBtn,
            isGenerating,
            busy: isGenerating || (userRows > rows.length) || (rows.length > 0 && !hasCopyBtn),
        };
    })()`).catch(() => ({ assistantCount: 0, userCount: 0, hasCopyBtn: false, isGenerating: false, busy: false }));
}

export async function waitForResponse(page, baselineAssistantCount, timeoutSec = 900) {
    const deadline = Date.now() + timeoutSec * 1000;
    const startTime = Date.now();
    const observation = new ResponseObservation();

    while (Date.now() < deadline) {
        await sleep(2000);
        await assertNoCaptcha(page, 'GigaChat');
        const uiErr = await detectGigaChatUiError(page);
        if (uiErr) {
            throw new Error(`GigaChat UI error: ${uiErr}`);
        }
        const snap = await page.evaluate(`(() => {
            const rows = Array.from(document.querySelectorAll('[class*="MessageItem-styled__AssistantRow"]'));
            const last = rows[rows.length - 1];
            const contentEl = last ? (last.querySelector('[class*="MessageItem-styled__AssistantContent"]') || last) : null;
            const copyBtn = last ? last.querySelector('button[data-da_name="MessageCopyButton"]') : null;
            const stopBtn = document.querySelector('button[data-da_name*="Stop"], button[aria-label*="Остановить"], button[aria-label*="Stop"]');
            const isGenerating = Boolean(stopBtn && stopBtn.offsetParent !== null);
            const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
                if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
                const t = (b.innerText || '').trim().toLowerCase();
                return t === 'продолжить' || t === 'продолжай' || t === 'continue' || t === 'продолжить генерацию';
            });
            return {
                assistantCount: rows.length,
                text: contentEl ? (contentEl.innerText || '').trim() : '',
                hasCopyBtn: Boolean(copyBtn && copyBtn.offsetParent !== null),
                isGenerating,
                hasContinueBtn: Boolean(continueBtn),
                hidden: document.visibilityState === 'hidden',
                progress: last ? last.innerText.length : 0,
            };
        })()`).catch(() => null);

        if (!snap) continue;
        if (snap.hidden) {
            const recovery = await observation.wakeStalledTab(page, snap);
            if (recovery) recordSubmit(page, recovery);
        }
        if (snap.assistantCount <= baselineAssistantCount && !snap.isGenerating) continue;

        const stableCount = observation.observe(snap.text, snap.isGenerating);

        if (snap.assistantCount > baselineAssistantCount && !snap.isGenerating) {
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
        const rows = Array.from(document.querySelectorAll('[class*="MessageItem-styled__AssistantRow"]'));
        if (!rows.length) return { ok: false, reason: 'No GigaChat assistant messages found.' };
        const last = rows[rows.length - 1];
        const copyBtn = last.querySelector('button[data-da_name="MessageCopyButton"]');

        ${copyButtonText.toString()}
        let copiedText = await copyButtonText(copyBtn);
        let copyMethod = 'dom';

        if (copiedText && copiedText.trim()) {
            copyMethod = 'clipboard-button';
        } else {
            const contentEl = last.querySelector('[class*="MessageItem-styled__AssistantContent"] [class*="MarkdownRoot"]')
                || last.querySelector('[class*="MessageItem-styled__AssistantContent"]')
                || last;
            copiedText = (contentEl.innerText || '').trim();
        }

        // GigaChat's MessageCopyButton copies rendered innerText without markdown fences.
        // Wrap CodeBlock containers into triple-backtick fences deterministically.
        const FENCE = String.fromCharCode(96).repeat(3);
        const hasFence = (copiedText || '').includes(FENCE);
        if (!hasFence) {
            const containers = Array.from(last.querySelectorAll('[class*="CodeBlock-styled__Container"]'));
            for (const box of containers) {
                const codeBtn = box.querySelector('button[aria-label="Скопировать код"], button[aria-label="Copy code" i]');
                const preEl = box.querySelector('pre');
                const codeEl = box.querySelector('code') || preEl;
                if (!codeEl) continue;

                const langSpan = box.querySelector('[class*="CodeBlock-styled__Header"] span');
                const lang = langSpan ? (langSpan.innerText || '').trim() : '';
                const exactBtnCode = await copyButtonText(codeBtn);
                const exactCode = (exactBtnCode != null && exactBtnCode !== '') ? exactBtnCode : (codeEl.textContent || '');
                const boxRawInner = (box.innerText || '').trim();
                const fenced = FENCE + lang + '\\n' + exactCode + '\\n' + FENCE;

                if (boxRawInner && copiedText.includes(boxRawInner)) {
                    copiedText = copiedText.replace(boxRawInner, () => fenced);
                } else {
                    const headerTxt = (box.querySelector('[class*="CodeBlock-styled__Header"]')?.innerText || '').trim();
                    const preTxt = (preEl ? preEl.innerText : codeEl.innerText) || '';
                    const candidate = headerTxt ? (headerTxt + '\\n' + preTxt) : preTxt;
                    if (candidate && copiedText.includes(candidate)) {
                        copiedText = copiedText.replace(candidate, () => fenced);
                    }
                }
            }
        }

        const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
            if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'продолжить' || t === 'продолжай' || t === 'continue' || t === 'продолжить генерацию';
        });

        const fastBtn = document.querySelector('button[data-da_name="PromptFormInputModeGigaButton"]');
        const reasonBtn = document.querySelector('button[data-da_name="PromptFormInputModeReasoningButton"]');
        const mode = reasonBtn?.getAttribute('aria-checked') === 'true'
            ? 'Продуманный ответ'
            : (fastBtn?.getAttribute('aria-checked') === 'true' ? 'Быстрый ответ' : '');

        return {
            ok: true,
            text: copiedText,
            copyMethod,
            hasContinueBtn: Boolean(continueBtn),
            mode,
            url: window.location.href,
            assistantCount: rows.length,
        };
    })()`);

    if (!res?.ok) {
        throw new Error(res?.reason || 'Failed to read GigaChat response.');
    }

    const trunc = detectLikelyTruncation(res.text);
    return {
        ...res,
        needsContinue: Boolean(res.hasContinueBtn || trunc.truncated),
        truncationReason: res.hasContinueBtn ? 'continue_button_visible' : trunc.reason,
    };
}

export async function triggerContinue(page, timeoutSec = 420) {
    await checkConsent(page);
    const baseline = await page.evaluate(`document.querySelectorAll('[class*="MessageItem-styled__AssistantRow"]').length`).catch(() => 0);

    const clickedBtn = await page.evaluateOnce(`(() => {
        const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
            if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'продолжить' || t === 'продолжай' || t === 'continue' || t === 'продолжить генерацию';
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
