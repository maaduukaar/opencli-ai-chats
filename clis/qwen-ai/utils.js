import { comparisonVisibleJs, resolveComparison } from './comparison.js';
import { copyButtonText } from '../_shared/copy.js';
import { recordSubmit } from '../_shared/diagnostics.js';
import path from 'node:path';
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

export const QWEN_HOST = 'chat.qwen.ai';
export const QWEN_URL = 'https://chat.qwen.ai/';
export const ALLOWED_QWEN_HOSTS = ['chat.qwen.ai'];

const TEXTAREA_SEL = 'textarea.message-input-textarea';
const SEND_BTN_SEL = '.chat-prompt-send-button button.send-button, button.send-button[aria-label="Отправить"], button.send-button[aria-label="Send"]';
const COPY_BTN_SEL = '.response-message-footer-actions .qwen-chat-package-comp-new-action-control-container-copy';

export async function ensureOnQwen(page, opts = {}) {
    const { forceNew = false } = opts;
    const curUrl = await page.evaluate('window.location.href').catch(() => '');
    const onQwen = isAllowedHost(curUrl, ALLOWED_QWEN_HOSTS);

    if (forceNew || !onQwen) {
        assertAllowedUrl(QWEN_URL, ALLOWED_QWEN_HOSTS);
        await page.goto(QWEN_URL);
        await waitForComposer(page, 15000);
        return;
    }
    await waitForComposer(page, 10000);
}

export async function waitForComposer(page, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        await assertNoCaptcha(page, 'Qwen');
        const ready = await page.evaluate(`(() => {
            const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
            return Boolean(ta && ta.offsetParent !== null);
        })()`).catch(() => false);
        if (ready) return true;
        await sleep(350);
    }
    await assertNoCaptcha(page, 'Qwen');
    throw new Error('Qwen composer textarea did not appear in time. Verify you are logged in to https://chat.qwen.ai/.');
}

export async function startNewChat(page) {
    const curUrl = await page.evaluate('window.location.href').catch(() => '');
    if (isAllowedHost(curUrl, ALLOWED_QWEN_HOSTS)) {
        const clicked = await page.evaluate(`(() => {
            const btn = document.querySelector('div[aria-label="Новый чат"], div[aria-label="New Chat"], .sidebar-entry-fixed-list__item');
            if (btn) { btn.click(); return true; }
            return false;
        })()`).catch(() => false);
        if (!clicked) {
            await page.goto(QWEN_URL);
        }
    } else {
        await page.goto(QWEN_URL);
    }

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
        const ok = await page.evaluate(`(() => {
            const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
            const msgs = document.querySelectorAll('.qwen-chat-message').length;
            const chips = document.querySelectorAll('.fileitem-btn').length;
            return Boolean(ta) && msgs === 0 && chips === 0;
        })()`).catch(() => false);
        if (ok) return true;
        await sleep(300);
    }
    await page.goto(QWEN_URL);
    await waitForComposer(page, 10000);
    return true;
}

const MODEL_TEXT_SEL = '.wms-trigger__text, .mms-trigger__name, .wms-trigger, .mms-trigger';
const MODEL_TRIGGER_SEL = '.wms-trigger, .mms-trigger, [aria-label="Select Model"]';
const THINK_LABEL_SEL = '.qwen-thinking-selector .qwen-chat-v2-dropdown-menu-select-label, .mode-selector-drawer-item-select .qwen-chat-v2-dropdown-menu-select-label';

export async function getQwenState(page) {
    const state = await page.evaluate(`(() => {
        const userBtn = document.querySelector('.user-menu-btn');
        const h5LoggedIn = Boolean(document.querySelector('.h5-layout') && !/войти|sign in|log in/i.test((document.querySelector('.header-mobile')?.innerText || '')));
        const modelEl = document.querySelector(${JSON.stringify(MODEL_TEXT_SEL)});
        const thinkEl = document.querySelector(${JSON.stringify(THINK_LABEL_SEL)});
        const userMsgs = document.querySelectorAll('.qwen-chat-message-user').length;
        const assistantMsgs = document.querySelectorAll('.qwen-chat-message-assistant').length;
        const stopIcon = document.querySelector('use[href*="stop"], [class*="stop-button"], button[aria-label*="Остановить"], button[aria-label*="Stop"]')
            || Array.from(document.querySelectorAll('use')).find((u) => (u.getAttribute('xlink:href') || u.getAttribute('href') || '').includes('stop'));
        const chips = Array.from(document.querySelectorAll('.fileitem-btn')).map((c) => ({
            text: (c.innerText || '').replace(/\\s+/g, ' ').trim(),
            hasSpinClass: Boolean(c.querySelector('.anticon-spin, .fileitem-loading-icon')),
        }));
        const bodyText = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
        const captchaText = /access verification|verify that you are a real person|verify you are human|подтвердите,? что вы (не робот|человек)/i.test(bodyText);
        return {
            url: window.location.href,
            title: document.title,
            loggedIn: Boolean(userBtn || h5LoggedIn),
            model: modelEl ? (modelEl.innerText || '').trim() : '',
            thinking: thinkEl ? (thinkEl.innerText || '').trim() : '',
            hasComposer: Boolean(document.querySelector(${JSON.stringify(TEXTAREA_SEL)})),
            userMessages: userMsgs,
            assistantMessages: assistantMsgs,
            isGenerating: Boolean(stopIcon && stopIcon.closest('button, div')?.offsetParent !== null),
            promptLen: (document.querySelector(${JSON.stringify(TEXTAREA_SEL)})?.value || '').length,
            captchaBlocked: captchaText,
            chips,
        };
    })()`);
    return state;
}

export async function listModelsAndModes(page) {
    return await page.evaluate(`(async () => {
        const trigger = document.querySelector(${JSON.stringify(MODEL_TRIGGER_SEL)});
        let models = [];
        if (trigger) {
            trigger.click();
            await new Promise((r) => setTimeout(r, 450));
            const more = document.querySelector('.wms-more-entry');
            if (more) {
                more.click();
                await new Promise((r) => setTimeout(r, 450));
            }
            models = Array.from(document.querySelectorAll('.wms-list__item, .mms-list__item')).map((item) => ({
                name: (item.querySelector('.wms-list__name-text, .mms-list__name-text')?.innerText || '').trim(),
                description: (item.querySelector('.wms-list__desc, .mms-list__desc')?.innerText || '').trim(),
                selected: item.classList.contains('wms-list__item--selected') || item.classList.contains('mms-list__item--selected'),
            })).filter((m) => m.name);
            const mask = document.querySelector('.ant-drawer-mask');
            if (mask) mask.click();
            else trigger.click();
            await new Promise((r) => setTimeout(r, 250));
        }

        const thinkTrigger = document.querySelector('.qwen-thinking-selector .qwen-chat-v2-dropdown-menu-trigger');
        const currentThink = (document.querySelector(${JSON.stringify(THINK_LABEL_SEL)})?.innerText || '').trim();
        let thinkingModes = [];
        if (thinkTrigger) {
            thinkTrigger.click();
            await new Promise((r) => setTimeout(r, 350));
            const popup = document.querySelector('.qwen-chat-v2-dropdown-menu-popup');
            if (popup) {
                thinkingModes = Array.from(popup.querySelectorAll('[role="menuitem"], .qwen-chat-v2-dropdown-menu-item, li, div'))
                    .map((el) => (el.innerText || '').trim())
                    .filter((t) => t && !t.includes('\\n') && t.length < 40);
                thinkingModes = Array.from(new Set(thinkingModes));
            }
            thinkTrigger.click();
        }
        return { models, currentThink, thinkingModes };
    })()`);
}

export async function selectModel(page, targetModel) {
    const requested = String(targetModel || '').trim();
    if (!requested) return { ok: true, skipped: true };

    const current = await page.evaluate(`(() => (document.querySelector(${JSON.stringify(MODEL_TEXT_SEL)})?.innerText || '').trim())()`).catch(() => '');
    if (current.toLowerCase() === requested.toLowerCase()) {
        return { ok: true, model: current, alreadySet: true };
    }

    const res = await page.evaluate(`(async () => {
        const want = ${JSON.stringify(requested)}.toLowerCase();
        const trigger = document.querySelector(${JSON.stringify(MODEL_TRIGGER_SEL)});
        if (!trigger) return { ok: false, reason: 'Model selector trigger (.wms-trigger / .mms-trigger) not found.' };
        trigger.click();
        await new Promise((r) => setTimeout(r, 450));
        const more = document.querySelector('.wms-more-entry');
        if (more) {
            more.click();
            await new Promise((r) => setTimeout(r, 450));
        }
        const items = Array.from(document.querySelectorAll('.wms-list__item, .mms-list__item'));
        const exact = items.find((item) => ((item.querySelector('.wms-list__name-text, .mms-list__name-text')?.innerText || '').trim().toLowerCase() === want));
        if (!exact) {
            const avail = items.map((i) => (i.querySelector('.wms-list__name-text, .mms-list__name-text')?.innerText || '').trim()).filter(Boolean);
            const mask = document.querySelector('.ant-drawer-mask');
            if (mask) mask.click();
            else trigger.click();
            return { ok: false, reason: 'Model "' + ${JSON.stringify(requested)} + '" not found. Available: ' + avail.join(', ') };
        }
        exact.click();
        let clickedMask = false;
        const closeEnd = Date.now() + 1200;
        while (Date.now() < closeEnd) {
            await new Promise((r) => setTimeout(r, 150));
            const popupOpen = Array.from(document.querySelectorAll('.mms-popup, .ant-drawer-mask')).some((el) => el.offsetParent !== null);
            if (!popupOpen) break;
            if (!clickedMask && closeEnd - Date.now() <= 600) {
                const mask = document.querySelector('.ant-drawer-mask');
                if (mask) mask.click();
                clickedMask = true;
            }
        }
        const updated = (document.querySelector(${JSON.stringify(MODEL_TEXT_SEL)})?.innerText || '').trim();
        return { ok: true, selected: updated };
    })()`);

    if (!res?.ok) {
        throw new Error(res?.reason || `Failed to select model "${requested}"`);
    }
    if ((res.selected || '').toLowerCase() !== requested.toLowerCase()) {
        throw new Error(`Model verification failed: requested "${requested}", actual "${res.selected || ''}"`);
    }
    return { ok: true, model: res.selected, alreadySet: false };
}

export async function selectThinking(page, modeArg) {
    if (!modeArg) return { ok: true, skipped: true };
    const raw = String(modeArg).trim().toLowerCase();
    const aliasMap = {
        auto: 'Авто',
        'авто': 'Авто',
        think: 'Мышление',
        thinking: 'Мышление',
        'мышление': 'Мышление',
        fast: 'Быстрый',
        'быстрый': 'Быстрый',
    };
    const canonical = aliasMap[raw] || String(modeArg).trim();

    const desktopCurrent = await page.evaluate(`(() => (document.querySelector('.qwen-thinking-selector .qwen-chat-v2-dropdown-menu-select-label')?.innerText || '').trim())()`).catch(() => '');
    if (desktopCurrent && desktopCurrent.toLowerCase() === canonical.toLowerCase()) {
        return { ok: true, thinking: desktopCurrent, alreadySet: true };
    }

    const res = await page.evaluate(`(async () => {
        const want = ${JSON.stringify(canonical)}.toLowerCase();
        const desktopTrigger = document.querySelector('.qwen-thinking-selector .qwen-chat-v2-dropdown-menu-trigger');
        if (desktopTrigger) {
            desktopTrigger.click();
            await new Promise((r) => setTimeout(r, 400));
            const popups = Array.from(document.querySelectorAll('.qwen-chat-v2-dropdown-menu-popup'))
                .filter((el) => el.offsetParent !== null);
            const popup = popups[popups.length - 1];
            if (!popup) {
                desktopTrigger.click();
                return { ok: false, reason: 'Thinking menu popup did not open.' };
            }
            const candidates = Array.from(popup.querySelectorAll('div, li, span, button'))
                .filter((el) => el.children.length === 0 && (el.innerText || '').trim().toLowerCase() === want);
            if (!candidates.length) {
                const avail = (popup.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean);
                desktopTrigger.click();
                return { ok: false, reason: 'Thinking mode "' + ${JSON.stringify(canonical)} + '" not found. Available: ' + avail.join(', ') };
            }
            candidates[0].click();
            await new Promise((r) => setTimeout(r, 400));
            const updated = (document.querySelector('.qwen-thinking-selector .qwen-chat-v2-dropdown-menu-select-label')?.innerText || '').trim();
            return { ok: true, thinking: updated };
        }

        const clearEnd = Date.now() + 1000;
        while (Date.now() < clearEnd) {
            const busyMask = Array.from(document.querySelectorAll('.ant-drawer-mask, .mms-popup')).some((el) => el.offsetParent !== null);
            if (!busyMask) break;
            await new Promise((r) => setTimeout(r, 150));
        }
        const modeOpenBtn = document.querySelector('.mode-select-open');
        if (!modeOpenBtn) return { ok: false, reason: 'Thinking selector trigger not found.' };
        modeOpenBtn.click();
        let mobTrigger = null;
        const openEnd = Date.now() + 1500;
        while (Date.now() < openEnd) {
            await new Promise((r) => setTimeout(r, 150));
            const cand = document.querySelector('.mode-selector-drawer-item-select .qwen-chat-v2-dropdown-menu-trigger')
                || document.querySelector('.mode-selector-drawer-item-select');
            if (cand && cand.offsetParent !== null) {
                mobTrigger = cand;
                break;
            }
        }
        const labelSel = '.mode-selector-drawer-item-select .qwen-chat-v2-dropdown-menu-select-label';
        const curMobile = (document.querySelector(labelSel)?.innerText || '').trim();
        const closeDrawer = async () => {
            const mask = document.querySelector('.ant-drawer-mask');
            if (mask) mask.click();
            else modeOpenBtn.click();
            const hideEnd = Date.now() + 800;
            while (Date.now() < hideEnd) {
                await new Promise((r) => setTimeout(r, 120));
                const stillVisible = Array.from(document.querySelectorAll('.ant-drawer-mask')).some((el) => el.offsetParent !== null);
                if (!stillVisible) break;
            }
        };
        if (curMobile.toLowerCase() === want) {
            await closeDrawer();
            return { ok: true, thinking: curMobile, alreadySet: true };
        }
        if (!mobTrigger) {
            await closeDrawer();
            return { ok: false, reason: 'Mobile thinking dropdown trigger not found.' };
        }
        mobTrigger.click();
        let popup = null;
        const popEnd = Date.now() + 1500;
        while (Date.now() < popEnd) {
            await new Promise((r) => setTimeout(r, 150));
            const popups = Array.from(document.querySelectorAll('.qwen-chat-v2-dropdown-menu-popup'))
                .filter((el) => el.offsetParent !== null && el.querySelectorAll('.qwen-chat-v2-dropdown-menu-item').length > 0);
            if (popups.length > 0) {
                popup = popups[popups.length - 1];
                break;
            }
        }
        if (!popup) {
            await closeDrawer();
            return { ok: false, reason: 'Mobile thinking menu popup did not open.' };
        }
        const menuItems = Array.from(popup.querySelectorAll('.qwen-chat-v2-dropdown-menu-item'));
        const matchedItem = menuItems.find((item) => ((item.querySelector('.qwen-chat-v2-dropdown-menu-item-label')?.innerText || item.innerText || '').trim().toLowerCase() === want));
        const fallbackLeaves = matchedItem ? [matchedItem] : Array.from(popup.querySelectorAll('div, li, span, button'))
            .filter((el) => el.children.length === 0 && (el.innerText || '').trim().toLowerCase() === want);
        if (!fallbackLeaves.length) {
            const avail = (popup.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean);
            await closeDrawer();
            return { ok: false, reason: 'Thinking mode "' + ${JSON.stringify(canonical)} + '" not found. Available: ' + avail.join(', ') };
        }
        fallbackLeaves[0].click();
        await new Promise((r) => setTimeout(r, 400));
        const updated = (document.querySelector(labelSel)?.innerText || '').trim();
        await closeDrawer();
        return { ok: true, thinking: updated };
    })()`);

    if (!res?.ok) {
        throw new Error(res?.reason || `Failed to select thinking mode "${canonical}"`);
    }
    if (res.thinking !== canonical) throw new Error('Qwen thinking verification failed: ' + res.thinking);
    return { ok: true, thinking: res.thinking, alreadySet: Boolean(res.alreadySet) };
}

export async function attachFiles(page, filePaths) {
    if (!filePaths || filePaths.length === 0) {
        return { ok: true, attached: [], count: 0 };
    }

    const baselineCount = await page.evaluate(`document.querySelectorAll('.fileitem-btn').length`).catch(() => 0);

    const slotIds = [];
    const meta = [];
    for (let i = 0; i < filePaths.length; i++) {
        const slot = `qwen_${i}_${Date.now()}`;
        const info = await stageFileInBrowser(page, filePaths[i], slot);
        slotIds.push(slot);
        meta.push(info);
    }

    const attachRes = await attachStagedFiles(page, slotIds, {
        mode: 'drop',
        dropSelector: '.message-input-container',
    });
    if (!attachRes?.ok) {
        throw new Error(attachRes?.reason || 'Failed to drop staged files into Qwen composer.');
    }

    const expectedTotal = baselineCount + filePaths.length;
    const deadline = Date.now() + 150000;
    let lastSnapshot = null;
    let parsedSince = 0;

    while (Date.now() < deadline) {
        await sleep(600);
        await assertNoCaptcha(page, 'Qwen');
        const uiErrDuringUpload = await detectQwenUiError(page);
        if (uiErrDuringUpload) {
            throw new Error(`Qwen UI error during file upload: ${uiErrDuringUpload}`);
        }
        lastSnapshot = await page.evaluate(`(() => {
            const chips = Array.from(document.querySelectorAll('.fileitem-btn')).map((chip) => {
                const namePart = (chip.querySelector('.fileitem-file-name-text')?.innerText || '').trim();
                const extPart = (chip.querySelector('.fileitem-file-name-ext')?.innerText || '').trim();
                const fullText = (chip.innerText || '').replace(/\\s+/g, ' ').trim();
                const parsingText = /анализ|загрузка|uploading|parsing/i.test(fullText);
                const spinEl = chip.querySelector('.anticon-spin, .fileitem-loading-icon');
                const spinning = Boolean(spinEl && spinEl.offsetParent !== null);
                const hasErr = /ошибка|failed|error|слишком большой|превышен|не поддерживается/i.test(fullText);
                return {
                    name: namePart + extPart,
                    fullText,
                    parsingText,
                    spinning,
                    hasErr,
                };
            });
            const toasts = Array.from(document.querySelectorAll('.ant-message-notice-content, .ant-notification-notice, [role="alert"]'))
                .map((el) => (el.innerText || '').trim())
                .filter(Boolean);
            return { chips, toasts };
        })()`);

        const chips = lastSnapshot?.chips || [];
        const errChips = chips.filter((c) => c.hasErr);
        if (errChips.length > 0) {
            throw new Error(`Qwen rejected file(s): ${errChips.map((c) => `${c.name} (${c.fullText})`).join('; ')}`);
        }

        const errToasts = (lastSnapshot?.toasts || []).filter((t) => /ошибка|error|fail|limit|лимит|размер|невозможно|слишком много|превышен/i.test(t));
        if (errToasts.length > 0) {
            throw new Error(`Qwen upload error toast: ${errToasts.join('; ')}`);
        }

        const allCountOk = chips.length >= expectedTotal;
        const noneParsingText = allCountOk && chips.every((c) => !c.parsingText);
        const noneSpinning = allCountOk && chips.every((c) => !c.spinning && !c.parsingText);

        if (noneSpinning) {
            return {
                ok: true,
                count: meta.length,
                attached: meta.map((m) => m.fileName),
                chips,
            };
        }

        if (noneParsingText) {
            if (!parsedSince) parsedSince = Date.now();
            // If size text already replaced "Анализ..." for 6s+, Qwen finished parsing
            if (Date.now() - parsedSince >= 6000) {
                return {
                    ok: true,
                    count: meta.length,
                    attached: meta.map((m) => m.fileName),
                    chips,
                };
            }
        } else {
            parsedSince = 0;
        }
    }

    throw new Error(`Timed out waiting for ${filePaths.length} file(s) to finish uploading/parsing in Qwen. Current chips: ${JSON.stringify(lastSnapshot?.chips || [])}`);
}

export async function fillPrompt(page, promptText) {
    const prompt = String(promptText || '').trim();
    if (!prompt) throw new Error('Prompt cannot be empty.');

    const setRes = await page.evaluate(`(() => {
        const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
        if (!ta) return { ok: false, reason: 'Textarea not found' };
        ta.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, ${JSON.stringify(prompt)});
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return { ok: true, len: ta.value.length };
    })()`);
    if (!setRes?.ok) {
        throw new Error(setRes?.reason || 'Failed to populate Qwen textarea.');
    }
    return setRes;
}

export async function submitPrompt(page, promptText) {
    const beforeUsers = await page.evaluate(`document.querySelectorAll('.qwen-chat-message-user').length`).catch(() => 0);
    await fillPrompt(page, promptText);

    // Wait up to 15s for Send button to be clickable (e.g. if files are still finalizing)
    const sendDeadline = Date.now() + 15000;
    let submittedAtMs = null;
    while (Date.now() < sendDeadline) {
        const res = await page.evaluateOnce(`(() => {
            const btn = document.querySelector(${JSON.stringify(SEND_BTN_SEL)});
            if (!btn || btn.offsetParent === null) return { ready: false };
            if (btn.disabled || btn.classList.contains('disabled') || btn.getAttribute('aria-disabled') === 'true') {
                return { ready: false };
            }
            const submittedAtMs = Math.round(performance.timeOrigin + performance.now());
            btn.click();
            return { ready: true, submittedAtMs };
        })()`);
        if (res?.ready) {
            submittedAtMs = res.submittedAtMs;
            recordSubmit(page, {phase:'clicked', submittedAtMs});
            break;
        }
        await sleep(400);
    }

    if (submittedAtMs === null) {
        throw new Error('Qwen Send button did not become enabled.');
    }

    // Verify user message bubble appeared in DOM
    const verifyDeadline = Date.now() + 25000;
    while (Date.now() < verifyDeadline) {
        const count = await page.evaluate(`document.querySelectorAll('.qwen-chat-message-user').length`).catch(() => 0);
        if (count > beforeUsers) {
            recordSubmit(page, {phase: 'confirmed'});
            return { ok: true, submittedAtMs, userMessages: count };
        }
        await sleep(400);
    }

    throw new Error('Prompt send was clicked, but no new user message bubble appeared within 25s.');
}

export async function detectQwenUiError(page, baselineAssistantCount = 0) {
    return await page.evaluate(`(() => {
        const nodes = Array.from(document.querySelectorAll('.ant-message-notice-content, .ant-notification-notice, [role="alert"], [role="dialog"]'));
        for (const el of nodes) {
            if (el.offsetParent === null) continue;
            const txt = (el.innerText || '').replace(/\\s+/g, ' ').trim();
            if (!txt) continue;
            if (/слишком много|превышен|лимит|максимальное количество|ошибка|попробуйте позже|rate limit|too many|busy|quota|limit reached|не удалось/i.test(txt)) {
                return txt;
            }
        }
        const assistants = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'));
        if (assistants.length > ${Number(baselineAssistantCount || 0)}) {
            const last = assistants[assistants.length - 1];
            const hasAnswerBody = Boolean(last && last.querySelector('.response-message-content'));
            const turnNotice = last ? (last.querySelector('.qwen-chat-message-select-turn-message')?.innerText || '').replace(/\\s+/g, ' ').trim() : '';
            const txt = (last ? (last.innerText || '') : '').replace(/\\s+/g, ' ').trim();
            const probe = turnNotice || txt;
            const errRe = /oops!.*issue connecting|испытывает высокую нагрузку|experiencing high load|something went wrong|service is currently|не удалось подключиться|попробуйте позже|try again later|вы достигли лимита|лимит обновится|обновите подписку|переключитесь на другую модель|reached (?:the |your )?.*limit|limit will reset|upgrade your (?:plan|subscription)|switch to another model|usage limit/i;
            if (probe && (turnNotice || !hasAnswerBody || txt.length <= 600) && errRe.test(probe)) {
                return probe;
            }
        }
        return null;
    })()`).catch(() => null);
}

// Read only the final response phase of the current assistant turn.
const answerNodesJs = `const contents = Array.from(last?.querySelectorAll('.response-message-content') ?? []);
        const finalNodes = contents.filter(el => el.classList.contains('phase-answer'));
        const answers = finalNodes.length ? finalNodes : contents.filter(el =>
            !Array.from(el.classList).some(c => c.startsWith('phase-')) &&
            !el.closest('[class*="thinking"], [class*="reasoning"]'));
        const answerText = answers.map(el => el.innerText || '').join('\\n\\n').trim();`;

function requireSingleAnswer(hasComparison) {
    if (hasComparison) throw new Error('COMPARISON_REQUIRED: choose an answer manually in Qwen, then use read.');
}

export async function detectQwenBusy(page) {
    return await page.evaluate(`(() => {
        const assistants = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'));
        const last = assistants[assistants.length - 1];
        ${answerNodesJs}
        const copyBtn = last ? last.querySelector(${JSON.stringify(COPY_BTN_SEL)}) : null;
        const hasCopyBtn = Boolean(copyBtn && copyBtn.offsetParent !== null);
        const stopIcon = document.querySelector('use[href*="stop"], [class*="stop-button"], button[aria-label*="Остановить"], button[aria-label*="Stop"]')
            || Array.from(document.querySelectorAll('use')).find((u) => (u.getAttribute('xlink:href') || u.getAttribute('href') || '').includes('stop'));
        const isGenerating = Boolean(stopIcon && stopIcon.closest('button, div')?.offsetParent !== null);
        const hasAbComparison = ${comparisonVisibleJs};
        const userMsgs = document.querySelectorAll('.qwen-chat-message-user').length;
        return {
            assistantCount: assistants.length,
            userCount: userMsgs,
            hasCopyBtn,
            isGenerating,
            hasAbComparison,
            busy: isGenerating || hasAbComparison || userMsgs > assistants.length || (assistants.length > 0 && (!hasCopyBtn || !answerText)),
        };
    })()`).catch(() => ({ assistantCount: 0, userCount: 0, hasCopyBtn: false, isGenerating: false, hasAbComparison: false, busy: false }));
}

export async function waitForResponse(page, baselineAssistantCount, timeoutSec = 900, comparison) {
    const deadline = Date.now() + timeoutSec * 1000;
    const observation = new ResponseObservation();
    let selected = false;
    const expected = comparison && comparison.mode !== 'manual' ? await page.evaluate(`(() => {
        const users = Array.from(document.querySelectorAll('.qwen-chat-message-user'));
        return { url: location.origin + location.pathname, turn: users.length, question: users.at(-1)?.innerText?.trim() || '' };
    })()`) : null;
    const startTime = Date.now();

    while (Date.now() < deadline) {
        await sleep(2000);
        await assertNoCaptcha(page, 'Qwen');
        const uiErr = await detectQwenUiError(page, baselineAssistantCount);
        if (uiErr) {
            throw new Error(`Qwen UI error: ${uiErr}`);
        }
        const snap = await page.evaluate(`(() => {
            const assistants = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'));
            const last = assistants[assistants.length - 1];
            ${answerNodesJs}
            const copyBtn = last ? last.querySelector(${JSON.stringify(COPY_BTN_SEL)}) : null;
            const stopIcon = document.querySelector('use[href*="stop"], [class*="stop-button"], button[aria-label*="Остановить"], button[aria-label*="Stop"]')
                || Array.from(document.querySelectorAll('use')).find((u) => (u.getAttribute('xlink:href') || u.getAttribute('href') || '').includes('stop'));
            const isGenerating = Boolean(stopIcon && stopIcon.closest('button, div')?.offsetParent !== null);
            const hasAbComparison = ${comparisonVisibleJs};
            const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
                if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
                const t = (b.innerText || '').trim().toLowerCase();
                return t === 'продолжить' || t === 'continue' || t === 'continue generating' || t === 'продолжить генерацию';
            });
            return {
                assistantCount: assistants.length,
                text: answerText,
                hasCopyBtn: Boolean(copyBtn && copyBtn.offsetParent !== null),
                isGenerating,
                hasAbComparison,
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
        if (snap.hasAbComparison) {
            if (!comparison || comparison.mode === 'manual') requireSingleAnswer(true);
            if (selected) throw new Error('COMPARISON_UNCONFIRMED: comparison reappeared; check Qwen');
            if (snap.isGenerating) continue;
            // New conversations may only receive their /c/ URL after the first token.
            const pending = await resolveComparison(page, { ...comparison, expected }, deadline);
            if (pending) return { pending };
            selected = true;
            observation.observe('', true);
            continue;
        }
        if (snap.assistantCount <= baselineAssistantCount && !snap.isGenerating) continue;

        const stableCount = observation.observe(snap.text, snap.isGenerating);

        if (snap.assistantCount > baselineAssistantCount && snap.text && !snap.isGenerating && !snap.hasCopyBtn && stableCount === 4) {
            await page.evaluate(`(() => {
                const down = document.querySelector('button[aria-label*="Прокрутить вниз"], button[aria-label*="Scroll down"]');
                if (down) down.click();
                const list = document.querySelectorAll('.qwen-chat-message-assistant');
                const last = list[list.length - 1];
                if (last && typeof last.scrollIntoView === 'function') last.scrollIntoView({ block: 'end' });
            })()`).catch(() => {});
        }

        // Complete when footer Copy button appeared and generation stopped; never cut short on tiny fragments without Copy button
        if (snap.assistantCount > baselineAssistantCount && snap.text && !snap.isGenerating && !snap.hasAbComparison) {
            const finished = snap.hasCopyBtn && stableCount >= 2;
            if (finished || (!snap.hasCopyBtn && snap.text.length >= 600 && stableCount >= 30)) {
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
        hasCopyBtn: false,
        hasContinueBtn: false,
        timedOut: true,
    };
}

export async function extractLastAssistantResponse(page) {
    requireSingleAnswer(await page.evaluate(comparisonVisibleJs));
    const res = await page.evaluate(`(async () => {
        const assistants = Array.from(document.querySelectorAll('.qwen-chat-message-assistant'));
        if (!assistants.length) return { ok: false, reason: 'No assistant messages found.' };
        const last = assistants[assistants.length - 1];
        ${answerNodesJs}
        if (!answerText) return {ok: false, reason: 'No final answer phase in the current Qwen turn.'};
        const copyBtn = last.querySelector(${JSON.stringify(COPY_BTN_SEL)});
        ${copyButtonText.toString()}
        let copiedText = await copyButtonText(copyBtn);
        let copyMethod = 'dom';

        const normalizeText = (s) => String(s || '')
            .replace(/\\r\\n/g, '\\n')
            .replace(/\\u00a0/g, ' ')
            .replace(/\\u200b/g, '');
        const CODE_NOISE_SEL = '.qwen-markdown-code-header, .qwen-markdown-code-header-wrapper, .cm-gutters, [class*="gutter"], .margin-view-overlays, .line-numbers, [class*="line-number"], [class*="margin-view"], .monaco-scrollable-element > .scrollbar, button, [role="button"]';
        const extractCleanPre = (pre) => {
            const pc = pre.cloneNode(true);
            for (const noise of pc.querySelectorAll(CODE_NOISE_SEL)) {
                noise.remove();
            }
            const cmLines = Array.from(pc.querySelectorAll('.cm-line'));
            let raw;
            if (cmLines.length) {
                raw = cmLines.map((line) => line.textContent).join('\\n');
            } else {
                const viewLines = Array.from(pc.querySelectorAll('.view-line'));
                if (viewLines.length) {
                    viewLines.sort((a, b) => (parseFloat(a.style.top || '0') || 0) - (parseFloat(b.style.top || '0') || 0));
                    raw = viewLines.map((line) => line.textContent).join('\\n');
                } else {
                    raw = (pc.querySelector('code') || pc).textContent;
                }
            }
            return normalizeText(raw);
        };

        const preBlocks = answers.flatMap(el => Array.from(el.querySelectorAll('pre')));
        const normalizedCopy = normalizeText(copiedText);
        const gutterNoiseLen = answers.reduce((sum, el) =>
            sum + Array.from(el.querySelectorAll('.cm-gutters, .margin-view-overlays, .line-numbers, .qwen-markdown-code-header, .qwen-markdown-code-header-wrapper'))
                .reduce((s, n) => s + (n.textContent || '').length, 0), 0);
        const expectedMinLen = Math.max(0, answerText.length - gutterNoiseLen) * 0.85;
        const codeMatchesCopy = (pre) => {
            const clean = extractCleanPre(pre).trim();
            if (!clean) return true;
            if (normalizedCopy.includes(clean)) return true;
            // Collapsed or virtualized CodeMirror widgets may omit middle lines in DOM:
            // verify the visible head and tail lines still appear inside the copied Markdown.
            const nonEmptyLines = clean.split('\\n').map(l => l.trim()).filter(Boolean);
            if (!nonEmptyLines.length) return true;
            const head = nonEmptyLines.slice(0, 3);
            const tail = nonEmptyLines.slice(-2);
            return head.every(line => normalizedCopy.includes(line)) &&
                   tail.every(line => normalizedCopy.includes(line));
        };

        if (normalizedCopy.trim() && normalizedCopy.length >= expectedMinLen && preBlocks.every(codeMatchesCopy)) {
            copyMethod = 'clipboard-button';
        } else {
            // innerText keeps code literal. Build fences around the actual code elements
            // to preserve code separately from prose.
            copiedText = answers.map(el => {
                const clone = el.cloneNode(true);
                for (const pre of clone.querySelectorAll('pre')) {
                    const body = extractCleanPre(pre);
                    const runs = body.match(new RegExp(String.fromCharCode(96) + '+', 'g')) || [];
                    const fence = String.fromCharCode(96).repeat(Math.max(3, ...runs.map(r => r.length + 1)));
                    pre.replaceWith(document.createTextNode('\\n' + fence + '\\n' + body + '\\n' + fence + '\\n'));
                }
                for (const noise of clone.querySelectorAll(CODE_NOISE_SEL)) {
                    noise.remove();
                }
                for (const br of clone.querySelectorAll('br')) br.replaceWith('\\n');
                for (const block of clone.querySelectorAll('p, div, li, h1, h2, h3, tr')) block.append('\\n');
                return normalizeText(clone.textContent).trim();
            }).join('\\n\\n');
            copyMethod = 'dom-answer';
        }

        const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
            if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'продолжить' || t === 'continue' || t === 'continue generating' || t === 'продолжить генерацию';
        });

        const modelEl = document.querySelector(${JSON.stringify(MODEL_TEXT_SEL)});
        const thinkEl = document.querySelector(${JSON.stringify(THINK_LABEL_SEL)});

        return {
            ok: true,
            text: copiedText,
            copyMethod,
            hasContinueBtn: Boolean(continueBtn),
            model: modelEl ? (modelEl.innerText || '').trim() : '',
            thinking: thinkEl ? (thinkEl.innerText || '').trim() : '',
            url: window.location.href,
            assistantCount: assistants.length,
        };
    })()`);

    if (!res?.ok) {
        throw new Error(res?.reason || 'Failed to read Qwen response.');
    }

    const trunc = detectLikelyTruncation(res.text);
    return {
        ...res,
        needsContinue: Boolean(res.hasContinueBtn || trunc.truncated),
        truncationReason: res.hasContinueBtn ? 'continue_button_visible' : trunc.reason,
    };
}

export async function triggerContinue(page, timeoutSec = 180, comparison) {
    const baseline = await page.evaluate(`document.querySelectorAll('.qwen-chat-message-assistant').length`).catch(() => 0);

    const clickedBtn = await page.evaluateOnce(`(() => {
        const continueBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
            if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'продолжить' || t === 'continue' || t === 'continue generating' || t === 'продолжить генерацию';
        });
        if (continueBtn) {
            continueBtn.click();
            return true;
        }
        return false;
    })()`);

    if (clickedBtn) {
        // Note: clicking inline Continue appends to existing assistant bubble rather than adding a new bubble
        const waitRes = await waitForResponse(page, Math.max(0, baseline - 1), timeoutSec, comparison);
        return { method: 'button', ...waitRes };
    }

    await submitPrompt(page, 'Continue where you stopped, in the same language, without repeating earlier text.');
    const waitRes = await waitForResponse(page, baseline, timeoutSec, comparison);
    return { method: 'prompt', ...waitRes };
}
