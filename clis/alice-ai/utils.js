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

export const ALICE_HOST = 'alice.yandex.ru';
export const ALICE_URL = 'https://alice.yandex.ru/';
export const ALLOWED_ALICE_HOSTS = ['alice.yandex.ru'];

const TEXTAREA_SEL = 'textarea[data-testid="inputbase-textarea"]';
const OKNYX_BTN_SEL = 'button[data-testid="oknyx"]';
const INTEL_BTN_SEL = 'button[aria-label="Выбор режима интеллекта Алисы"]';
const NEW_CHAT_BTN_SEL = 'button[data-testid="new-chat-button"]';

const MODE_MAP = {
    'авто': { canonical: 'Авто', testId: 'button-pro', triggerRe: /^интеллект:\s*авто$/i },
    'auto': { canonical: 'Авто', testId: 'button-pro', triggerRe: /^интеллект:\s*авто$/i },
    'экспертный': { canonical: 'Экспертный', testId: 'button-alice-agents-expert', triggerRe: /^интеллект:\s*эксперт/i },
    'эксперт': { canonical: 'Экспертный', testId: 'button-alice-agents-expert', triggerRe: /^интеллект:\s*эксперт/i },
    'expert': { canonical: 'Экспертный', testId: 'button-alice-agents-expert', triggerRe: /^интеллект:\s*эксперт/i },
};

export function resolveModeSpec(targetMode) {
    const raw = String(targetMode || '').trim().toLowerCase();
    return MODE_MAP[raw] || null;
}

export async function ensureOnAlice(page, opts = {}) {
    const { forceNew = false } = opts;
    const curUrl = await page.evaluate('window.location.href').catch(() => '');
    const onAlice = isAllowedHost(curUrl, ALLOWED_ALICE_HOSTS);
    if (forceNew || !onAlice) {
        assertAllowedUrl(ALICE_URL, ALLOWED_ALICE_HOSTS);
        await page.goto(ALICE_URL);
        await waitForComposer(page, 15000);
        return;
    }
    await waitForComposer(page, 10000);
}

export async function waitForComposer(page, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        await assertNoCaptcha(page, 'Alice');
        const ready = await page.evaluate(`(() => {
            const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
            return Boolean(ta && ta.offsetParent !== null);
        })()`).catch(() => false);
        if (ready) return true;
        await sleep(350);
    }
    await assertNoCaptcha(page, 'Alice');
    throw new Error('Alice composer textarea did not appear in time. Verify you are logged in to https://alice.yandex.ru/.');
}

export async function startNewChat(page) {
    assertAllowedUrl(ALICE_URL, ALLOWED_ALICE_HOSTS);
    const clicked = await page.evaluate(`(() => {
        const btn = document.querySelector(${JSON.stringify(NEW_CHAT_BTN_SEL)});
        if (btn && btn.offsetParent !== null) {
            btn.click();
            return true;
        }
        return false;
    })()`).catch(() => false);

    if (!clicked) {
        await page.goto(ALICE_URL);
    }

    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
        await sleep(350);
        const snap = await page.evaluate(`(() => {
            const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
            const chips = document.querySelectorAll('[data-testid="file-stack-item-file"]').length;
            const assistantCount = document.querySelectorAll('[data-testid*="assistant"], [data-testid*="alice-message"], [class*="Message-Container"][class*="alice"], [class*="Answer"]').length;
            return { hasTa: Boolean(ta), chips, assistantCount, path: window.location.pathname };
        })()`).catch(() => null);
        if (snap && snap.hasTa && snap.chips === 0 && (snap.path === '/' || snap.assistantCount === 0)) {
            return true;
        }
    }
    await page.goto(ALICE_URL);
    await waitForComposer(page, 10000);
    return true;
}

export async function getAliceState(page) {
    return await page.evaluate(`(() => {
        const footerBtn = document.querySelector('[data-testid="chat-sidebar-hybrid-trigger"]');
        const userText = footerBtn ? (footerBtn.innerText || '').replace(/\\s+/g, ' ').trim() : '';
        const intelBtn = document.querySelector(${JSON.stringify(INTEL_BTN_SEL)});
        const intelText = intelBtn ? (intelBtn.innerText || '').replace(/\\s+/g, ' ').trim() : '';
        const chips = Array.from(document.querySelectorAll('[data-testid="file-stack-item-file"]')).map((el) => ({
            title: (el.querySelector('[data-testid="file-title"]')?.innerText || '').trim(),
            description: (el.querySelector('[data-testid="file-description"]')?.innerText || '').trim(),
        }));
        const oknyx = document.querySelector(${JSON.stringify(OKNYX_BTN_SEL)});
        const oknyxAria = oknyx ? (oknyx.getAttribute('aria-label') || '') : '';
        const stopBtn = document.querySelector('button[data-testid="oknyx"][aria-label*="стоп" i], button[data-testid="oknyx"][aria-label*="stop" i], button[aria-label*="Остановить"], button[aria-label*="Stop"], button[data-testid*="stop"]');
        const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
        const oknyxCls = oknyx ? (oknyx.className || '') : '';
        const chatRoot = document.querySelector('[data-testid="alice-chat"]') || document.body;
        const userMsgsCount = chatRoot.querySelectorAll('.Message.Message_from_user').length;
        const assistantMsgsCount = chatRoot.querySelectorAll('[data-testid="futuris-card-renderer-progressive-markdown"], .Message:not(.Message_from_user)').length;
        const copyBtns = Array.from(chatRoot.querySelectorAll('button[data-testid="context-menu-copy-button"], button[aria-label="Копировать"]'))
            .filter((b) => !b.closest('[data-testid="codeblock"]') && !b.closest('.Message_from_user')).length;
        return {
            url: window.location.href,
            title: document.title,
            vis: document.visibilityState, focused: document.hasFocus(),
            loggedIn: Boolean(footerBtn && userText && !/войти|login|sign in/i.test(userText)),
            mode: intelText.replace(/^Интеллект:\\s*/i, '').trim() || intelText,
            intelLabel: intelText,
            hasComposer: Boolean(ta && ta.offsetParent !== null),
            promptLen: ta ? (ta.value || '').length : -1,
            oknyxAria,
            oknyxDisabled: oknyx ? (oknyx.disabled || oknyx.getAttribute('aria-disabled') === 'true' || oknyxCls.includes('disabled')) : true,
            attachmentsCount: chips.length,
            attachments: chips,
            userMessages: userMsgsCount,
            assistantMessages: assistantMsgsCount,
            copyButtonsCount: copyBtns,
            isGenerating: Boolean(stopBtn && stopBtn.offsetParent !== null),
        };
    })()`);
}

export async function listModes(page) {
    return await page.evaluate(`(async () => {
        const trigger = document.querySelector(${JSON.stringify(INTEL_BTN_SEL)});
        if (!trigger) return [];
        const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
        if (!wasOpen) {
            trigger.click();
            await new Promise((r) => setTimeout(r, 400));
        }
        const items = Array.from(document.querySelectorAll('menu [role="menuitemcheckbox"], .InputControlsMenu-Item')).map((btn) => ({
            testId: btn.getAttribute('data-testid') || '',
            name: (btn.querySelector('.InputControlsMenu-ItemTitle')?.innerText || '').trim(),
            description: (btn.querySelector('.InputControlsMenu-ItemDescription')?.innerText || '').trim(),
            selected: btn.getAttribute('aria-checked') === 'true',
        })).filter((m) => m.name);
        if (!wasOpen && trigger.getAttribute('aria-expanded') === 'true') {
            trigger.click();
            await new Promise((r) => setTimeout(r, 250));
        }
        return items;
    })()`);
}

export async function selectMode(page, targetMode) {
    if (!targetMode) return { ok: true, skipped: true };
    const spec = resolveModeSpec(targetMode);
    if (!spec) {
        throw new Error(`Unknown Alice mode "${targetMode}". Expected: Авто | Экспертный.`);
    }

    const curBefore = await getAliceState(page);
    if (spec.triggerRe.test(curBefore.intelLabel || '')) {
        return { ok: true, mode: curBefore.mode, alreadySet: true };
    }

    return await withFocusLock(async () => {
        await ensureTabFocused(page);
        const cur = await getAliceState(page);
        if (spec.triggerRe.test(cur.intelLabel || '')) {
            return { ok: true, mode: cur.mode, alreadySet: true };
        }

        const itemSelector = `button[data-testid=${JSON.stringify(spec.testId)}]`;
        const canonicalLower = spec.canonical.toLowerCase();

        const findVisibleItem = async () => await page.evaluate(`(() => {
            const direct = document.querySelector(${JSON.stringify(itemSelector)});
            const item = direct || Array.from(document.querySelectorAll('menu [role="menuitemcheckbox"], .InputControlsMenu-Item'))
                .find((b) => (b.querySelector('.InputControlsMenu-ItemTitle')?.innerText || b.innerText || '').trim().toLowerCase() === ${JSON.stringify(canonicalLower)});
            if (!item || !item.getClientRects().length) return null;
            const r = item.getBoundingClientRect();
            return {
                found: true,
                x: Math.round(r.left + r.width / 2),
                y: Math.round(r.top + r.height / 2),
                checked: item.getAttribute('aria-checked') === 'true',
            };
        })()`);

        const pollMenuItem = async (timeoutMs) => {
            const end = Date.now() + timeoutMs;
            while (Date.now() < end) {
                const found = await findVisibleItem();
                if (found?.found) return found;
                await sleep(200);
            }
            return null;
        };

        const tryExpertWidget = async () => {
            if (spec.canonical !== 'Экспертный') return null;
            const wInfo = await page.evaluate(`(() => {
                const w = document.querySelector('button[aria-label="Интеллект, Режим «Эксперт»"]')
                    || Array.from(document.querySelectorAll('button')).find((b) => b.offsetParent !== null && /интеллект.*эксперт/i.test(b.getAttribute('aria-label') || ''));
                if (!w || !w.getClientRects().length) return { found: false };
                w.click();
                const r = w.getBoundingClientRect();
                return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            })()`).catch(() => ({ found: false }));
            if (!wInfo?.found) return null;

            const pollLabel = async (timeoutMs) => {
                const end = Date.now() + timeoutMs;
                let lastLabel = '';
                while (Date.now() < end) {
                    await sleep(250);
                    lastLabel = await page.evaluate(`(document.querySelector(${JSON.stringify(INTEL_BTN_SEL)})?.innerText || '').replace(/\\s+/g, ' ').trim()`).catch(() => '');
                    if (spec.triggerRe.test(lastLabel)) return { matched: true, labelAfter: lastLabel };
                }
                return { matched: false, labelAfter: lastLabel };
            };

            let wRes = await pollLabel(2000);
            if (!wRes.matched) {
                await page.nativeClick(wInfo.x, wInfo.y);
                wRes = await pollLabel(1500);
            }
            if (wRes.matched) {
                const quotaErr = await detectAliceQuotaError(page);
                if (quotaErr) throw new Error(`Alice UI quota error: ${quotaErr}`);
                return { ok: true, mode: spec.canonical, label: wRes.labelAfter, alreadySet: false, viaWidget: true };
            }
            return null;
        };

        const openTriggerAndPoll = async () => {
            const stepARes = await page.evaluate(`(() => {
                const trigger = document.querySelector(${JSON.stringify(INTEL_BTN_SEL)});
                if (!trigger) return { ok: false, reason: 'Alice intelligence selector button not found.' };
                if (trigger.getAttribute('aria-expanded') !== 'true') {
                    trigger.click();
                }
                const r = trigger.getBoundingClientRect();
                return { ok: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            })()`);
            if (!stepARes?.ok) {
                throw new Error(stepARes?.reason || 'Alice intelligence selector button not found.');
            }
            let found = await pollMenuItem(1600);
            if (!found) {
                const trigState = await page.evaluate(`(() => {
                    const trigger = document.querySelector(${JSON.stringify(INTEL_BTN_SEL)});
                    if (!trigger) return null;
                    const r = trigger.getBoundingClientRect();
                    return { expanded: trigger.getAttribute('aria-expanded') === 'true', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
                })()`);
                if (trigState && !trigState.expanded) {
                    await page.nativeClick(trigState.x, trigState.y);
                    found = await pollMenuItem(1600);
                }
            }
            return found;
        };

        // Step A + Step B
        let itemInfo = await openTriggerAndPoll();

        // Widget fallback before hydration wait
        if (!itemInfo && spec.canonical === 'Экспертный') {
            const wDone = await tryExpertWidget();
            if (wDone) return wDone;
        }

        // Hydration wait (1500ms) + retry Step A + widget fallback
        if (!itemInfo) {
            await sleep(1500);
            itemInfo = await openTriggerAndPoll();
            if (!itemInfo && spec.canonical === 'Экспертный') {
                const wDone2 = await tryExpertWidget();
                if (wDone2) return wDone2;
            }
        }

        // Hard-reload recovery if persistent tab SPA state is stale
        if (!itemInfo) {
            await page.evaluate('window.location.reload()').catch(() => {});
            await sleep(3500);
            await waitForComposer(page, 15000);
            await sleep(1500);
            itemInfo = await openTriggerAndPoll();
            if (!itemInfo && spec.canonical === 'Экспертный') {
                const wDone3 = await tryExpertWidget();
                if (wDone3) return wDone3;
            }
        }

        if (!itemInfo) {
            const diag = await page.evaluate(`(() => {
                const trigger = document.querySelector(${JSON.stringify(INTEL_BTN_SEL)});
                const widget = document.querySelector('button[aria-label="Интеллект, Режим «Эксперт»"]')
                    || Array.from(document.querySelectorAll('button')).find((b) => b.offsetParent !== null && /интеллект.*эксперт/i.test(b.getAttribute('aria-label') || ''));
                const avail = Array.from(document.querySelectorAll('menu [role="menuitemcheckbox"], .InputControlsMenu-Item'))
                    .map((b) => (b.getAttribute('data-testid') || '') + ':' + (b.innerText || '').trim().slice(0, 40));
                return {
                    avail,
                    expanded: trigger ? trigger.getAttribute('aria-expanded') : null,
                    widgetFound: Boolean(widget && widget.getClientRects().length),
                    label: trigger ? (trigger.innerText || '').replace(/\\s+/g, ' ').trim() : '',
                };
            })()`).catch(() => ({ avail: [], expanded: null, widgetFound: false, label: '' }));
            throw new Error(`Alice mode button not found: ${spec.testId} (avail: ${JSON.stringify(diag.avail)}, expanded: ${JSON.stringify(diag.expanded)}, widgetFound: ${diag.widgetFound}, label: ${JSON.stringify(diag.label)})`);
        }

        // Step C: Click item cleanly via item.click(), then poll for selection
        const pollSelection = async (timeoutMs) => {
            const end = Date.now() + timeoutMs;
            let last = { labelAfter: '', checkedAfter: false };
            while (Date.now() < end) {
                await sleep(250);
                last = await page.evaluate(`(() => {
                    const labelAfter = (document.querySelector(${JSON.stringify(INTEL_BTN_SEL)})?.innerText || '').replace(/\\s+/g, ' ').trim();
                    const direct = document.querySelector(${JSON.stringify(itemSelector)});
                    const item = direct || Array.from(document.querySelectorAll('menu [role="menuitemcheckbox"], .InputControlsMenu-Item'))
                        .find((b) => (b.querySelector('.InputControlsMenu-ItemTitle')?.innerText || b.innerText || '').trim().toLowerCase() === ${JSON.stringify(canonicalLower)});
                    const checkedAfter = item ? item.getAttribute('aria-checked') === 'true' : false;
                    return { labelAfter, checkedAfter };
                })()`);
                if (spec.triggerRe.test(last.labelAfter || '') || last.checkedAfter) {
                    return { matched: true, ...last };
                }
            }
            return { matched: false, ...last };
        };

        await page.evaluate(`(() => {
            const direct = document.querySelector(${JSON.stringify(itemSelector)});
            const item = direct || Array.from(document.querySelectorAll('menu [role="menuitemcheckbox"], .InputControlsMenu-Item'))
                .find((b) => (b.querySelector('.InputControlsMenu-ItemTitle')?.innerText || b.innerText || '').trim().toLowerCase() === ${JSON.stringify(canonicalLower)});
            if (item) item.click();
        })()`);

        let selRes = await pollSelection(2500);
        if (!selRes.matched) {
            const retryItem = await findVisibleItem();
            if (retryItem) {
                await page.nativeClick(retryItem.x, retryItem.y);
                selRes = await pollSelection(2000);
            }
        }

        await page.evaluate(`(() => {
            const trigger = document.querySelector(${JSON.stringify(INTEL_BTN_SEL)});
            if (trigger && trigger.getAttribute('aria-expanded') === 'true') {
                trigger.click();
            }
        })()`).catch(() => {});
        await sleep(300);

        const finalLabel = await page.evaluate(`(document.querySelector(${JSON.stringify(INTEL_BTN_SEL)})?.innerText || '').replace(/\\s+/g, ' ').trim()`).catch(() => selRes.labelAfter || '');

        if (!spec.triggerRe.test(finalLabel || '') && !selRes.checkedAfter) {
            throw new Error(`Alice mode verification failed: requested "${spec.canonical}", actual "${finalLabel || ''}"`);
        }
        if (spec.canonical === 'Экспертный') {
            const quotaErr = await detectAliceQuotaError(page);
            if (quotaErr) throw new Error(`Alice UI quota error: ${quotaErr}`);
        }
        return { ok: true, mode: spec.canonical, label: finalLabel, alreadySet: false };
    });
}

export async function detectAliceQuotaError(page) {
    return await page.evaluate(`(() => {
        const bodyText = (document.body?.innerText || '').replace(/\\s+/g, ' ');
        const m = bodyText.match(/(?:Достигнут лимит эксперта[^\\n]{0,120}|Лимит обновится через[^\\n]{0,80})/i);
        return m ? m[0].trim() : null;
    })()`).catch(() => null);
}

export async function detectAliceUiError(page) {
    return await page.evaluate(`(() => {
        const nodes = Array.from(document.querySelectorAll('[role="alert"], [class*="Toast"], [class*="toast"], [class*="Notification"]'));
        for (const el of nodes) {
            if (el.offsetParent === null) continue;
            const txt = (el.innerText || '').replace(/\\s+/g, ' ').trim();
            if (!txt) continue;
            if (/ошибка|не удалось|превышен|максимальн|слишком много|лимит|не поддержива|попробуйте позже|error|limit|too many/i.test(txt)) {
                return txt;
            }
        }
        return null;
    })()`).catch(() => null);
}

export async function attachFiles(page, filePaths) {
    if (!filePaths || filePaths.length === 0) {
        return { ok: true, attached: [], count: 0 };
    }

    const baselineCount = await page.evaluate(`document.querySelectorAll('[data-testid="file-stack-item-file"]').length`).catch(() => 0);

    const slotIds = [];
    const meta = [];
    for (let i = 0; i < filePaths.length; i++) {
        const slot = `alice_${i}_${Date.now()}`;
        const info = await stageFileInBrowser(page, filePaths[i], slot);
        slotIds.push(slot);
        meta.push(info);
    }

    // Alice handles drop on window/document, so dropping on body bubbles cleanly once
    const dropRes = await attachStagedFiles(page, slotIds, {
        mode: 'drop',
        dropSelector: 'body',
    });
    if (!dropRes?.ok) {
        throw new Error(dropRes?.reason || 'Failed to drop staged files on Alice page.');
    }

    const expectedTotal = baselineCount + filePaths.length;
    const deadline = Date.now() + 120000;
    let lastChips = [];
    let readyStreak = 0;

    // Give Alice 2.5s to transition newly dropped files into "Изучаю файл"
    await sleep(2500);

    while (Date.now() < deadline) {
        await sleep(1000);
        await assertNoCaptcha(page, 'Alice');
        const uiErr = await detectAliceUiError(page);
        if (uiErr) {
            throw new Error(`Alice UI file error: ${uiErr}`);
        }

        lastChips = await page.evaluate(`(() => {
            return Array.from(document.querySelectorAll('[data-testid="file-stack-item-file"]')).map((el) => {
                const title = (el.querySelector('[data-testid="file-title"]')?.innerText || '').trim();
                const desc = (el.querySelector('[data-testid="file-description"]')?.innerText || '').trim();
                const loading = /изучаю|загруз|анализ|loading|parsing/i.test(desc) || !desc;
                const err = /ошибка|не удалось|не поддержи|слишком|failed|error/i.test(desc);
                return { title, desc, loading, err };
            });
        })()`).catch(() => []);

        const errChip = lastChips.find((c) => c.err);
        if (errChip) {
            throw new Error(`Alice rejected file "${errChip.title}": ${errChip.desc}`);
        }

        if (lastChips.length >= expectedTotal && lastChips.every((c) => !c.loading)) {
            readyStreak += 1;
            if (readyStreak >= 5) {
                return {
                    ok: true,
                    count: meta.length,
                    attached: meta.map((m) => m.fileName),
                    chips: lastChips,
                };
            }
        } else {
            readyStreak = 0;
        }
    }

    throw new Error(`Timed out waiting for ${filePaths.length} file(s) in Alice. Current chips: ${JSON.stringify(lastChips)}`);
}

export async function fillPrompt(page, promptText) {
    const prompt = String(promptText || '').trim();
    if (!prompt) throw new Error('Prompt cannot be empty.');

    const res = await page.evaluate(`(() => {
        const ta = document.querySelector(${JSON.stringify(TEXTAREA_SEL)});
        if (!ta) return { ok: false, reason: 'Alice textarea not found.' };
        ta.focus();
        ta.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        ta.dispatchEvent(new FocusEvent('focus', { bubbles: false }));
        const prevVal = ta.value;
        if (ta._valueTracker) {
            ta._valueTracker.setValue('__opencli_reset__' + Date.now());
        }
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, ${JSON.stringify(prompt)});
        ta.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: ${JSON.stringify(prompt)}, inputType: 'insertText' }));
        ta.dispatchEvent(new Event('change', { bubbles: true }));
        const reactPropsKey = Object.keys(ta).find((k) => k.startsWith('__reactProps'));
        const reactProps = reactPropsKey ? ta[reactPropsKey] : null;
        const propValLen = reactProps && typeof reactProps.value === 'string' ? reactProps.value.length : -1;
        return { ok: true, len: ta.value.length, prevLen: (prevVal || '').length, propValLen, method: 'react-setter' };
    })()`);
    if (!res?.ok) {
        throw new Error(res?.reason || 'Failed to populate Alice textarea.');
    }
    return res;
}

export async function submitPrompt(page, promptText) {
    return await withFocusLock(async () => {
        const focus = await ensureTabFocused(page);
        const before = await getAliceState(page);
        if (/эксперт/i.test(before.mode || '')) {
            const quotaErr = await detectAliceQuotaError(page);
            if (quotaErr) throw new Error(`Alice UI quota error: ${quotaErr}`);
        }
        await fillPrompt(page, promptText);
        const sendDeadline = Date.now() + 20000;
        let submittedAtMs = null;
        while (Date.now() < sendDeadline) {
            const res = await page.evaluate(`(() => {
                const loadingChips = Array.from(document.querySelectorAll('[data-testid="file-description"]'))
                    .some((el) => /изучаю|загруз|анализ/i.test((el.innerText || '').trim()));
                if (loadingChips) return { ok: false, reason: 'files_still_indexing' };
                const btn = document.querySelector(${JSON.stringify(OKNYX_BTN_SEL)});
                if (!btn || btn.offsetParent === null) return { ok: false };
                const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
                if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return { ok: false };
                if (btn.classList.contains('StandaloneOknyx_disabled')) return { ok: false };
                if (aria !== 'отправить' && aria !== 'send') return {ok:false};
                btn.scrollIntoView({ behavior: 'instant', block: 'center' });
                const button = btn;
                ${sendPointJs}
            })()`);
            if (res?.focusLost) throw new Error('FOCUS_REQUIRED: tab lost focus before Send');
            if (res?.ok) {
                submittedAtMs = responseClockMs();
                recordSubmit(page, {phase: 'clicked', submittedAtMs, focus});
                await sendAtPoint(page, res);
                break;
            }
            await sleep(500);
        }

        if (submittedAtMs === null) {
            throw new Error('Alice Send button (oknyx[aria-label="Отправить"]) did not become enabled.');
        }

        const verifyStart = Date.now();
        const verifyDeadline = verifyStart + 25000;
        let snap;
        while (Date.now() < verifyDeadline) {
            const uiErr = await detectAliceUiError(page);
            if (uiErr) throw new Error('Alice UI error after Send: ' + uiErr);
            const state = await getAliceState(page);
            snap = {url:state.url, users:state.userMessages, assistants:state.assistantMessages,
                generating:state.isGenerating, promptLen:state.promptLen, vis:state.vis, focus:state.focused};
            if (snap.users > before.userMessages || snap.assistants > before.assistantMessages ||
                (snap.generating && !before.isGenerating && snap.promptLen === 0)) {
                recordSubmit(page, {phase:'confirmed', ...snap});
                return {ok:true, submittedAtMs, ...snap};
            }
            await sleep(450);
        }
        const quotaErrAfter = await detectAliceQuotaError(page);
        if (quotaErrAfter) throw new Error(`Alice UI quota error: ${quotaErrAfter}`);
        throw new Error('SUBMIT_UNCONFIRMED: Alice. ' + JSON.stringify(snap));
    });
}

// Defensive chat message discovery — verified & refined against live Alice DOM
export async function detectAliceBusy(page) {
    return await page.evaluate(`(() => {
        const root = document.querySelector('[data-testid="alice-chat"]') || document.body;
        const copyBtns = Array.from(root.querySelectorAll('button[data-testid="context-menu-copy-button"], button[aria-label="Копировать"]'))
            .filter((b) => b.offsetParent !== null && !b.closest('[data-testid="codeblock"]') && !b.closest('.Message_from_user'));
        const userMsgs = root.querySelectorAll('.Message.Message_from_user').length;
        const assistantMsgs = root.querySelectorAll('[data-testid="futuris-card-renderer-progressive-markdown"]').length;
        const stopBtn = document.querySelector('button[data-testid="oknyx"][aria-label*="стоп" i], button[data-testid="oknyx"][aria-label*="stop" i], button[aria-label*="Остановить"], button[aria-label*="Stop"], button[data-testid*="stop"]');
        const isGenerating = Boolean(stopBtn && stopBtn.offsetParent !== null);
        const bodyLen = (root.innerText || '').trim().length;
        return {
            copyBtnsCount: copyBtns.length,
            userCount: userMsgs,
            assistantCount: assistantMsgs,
            isGenerating,
            bodyLen,
            busy: isGenerating || (copyBtns.length === 0 && window.location.pathname.includes('/chat/')) || (userMsgs > 0 && assistantMsgs === 0 && window.location.pathname.includes('/chat/')),
        };
    })()`).catch(() => ({ copyBtnsCount: 0, userCount: 0, assistantCount: 0, isGenerating: false, bodyLen: 0, busy: false }));
}

export async function waitForResponse(page, baselineSnap = { copyBtnsCount: 0, bodyLen: 0 }, timeoutSec = 900) {
    const deadline = Date.now() + timeoutSec * 1000;
    const startTime = Date.now();
    const observation = new ResponseObservation();

    while (Date.now() < deadline) {
        await sleep(2000);
        await assertNoCaptcha(page, 'Alice');
        const uiErr = await detectAliceUiError(page);
        if (uiErr) {
            throw new Error(`Alice UI error: ${uiErr}`);
        }

        const snap = await page.evaluate(`(() => {
            const root = document.querySelector('[data-testid="alice-chat"]') || document.body;
            const copyBtns = Array.from(root.querySelectorAll('button[data-testid="context-menu-copy-button"], button[aria-label="Копировать"]'))
                .filter((b) => b.offsetParent !== null && !b.closest('[data-testid="codeblock"]') && !b.closest('.Message_from_user'));
            const assistantNodes = root.querySelectorAll('[data-testid="futuris-card-renderer-progressive-markdown"]');
            const lastAssistant = assistantNodes[assistantNodes.length - 1];
            const stopBtn = document.querySelector('button[data-testid="oknyx"][aria-label*="стоп" i], button[data-testid="oknyx"][aria-label*="stop" i], button[aria-label*="Остановить"], button[aria-label*="Stop"], button[data-testid*="stop"]');
            const isGenerating = Boolean(stopBtn && stopBtn.offsetParent !== null);
            const continueBtn = Array.from(root.querySelectorAll('button, [role="button"]')).find((b) => {
                if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
                const t = (b.innerText || '').trim().toLowerCase();
                return t === 'продолжить' || t === 'continue' || t === 'продолжить генерацию';
            });
            const chatText = lastAssistant ? (lastAssistant.innerText || '').trim() : '';
            return {
                copyBtnsCount: copyBtns.length,
                assistantCount: assistantNodes.length,
                isGenerating,
                hasContinueBtn: Boolean(continueBtn),
                chatText,
            };
        })()`).catch(() => null);

        if (!snap) continue;

        const stableCount = observation.observe(snap.chatText, snap.isGenerating);

        if (!snap.isGenerating) {
            const hasNewCopy = snap.copyBtnsCount > (baselineSnap.copyBtnsCount || 0);
            const hasNewAssistant = snap.assistantCount > (baselineSnap.assistantCount || 0);
            if ((hasNewCopy && stableCount >= 2) || (hasNewAssistant && (snap.chatText.length >= 600 && stableCount >= 150))) {
                return {
                    completed: true,
                    completedAtMs: observation.idleSinceMs,
                    sawGeneration: observation.sawGeneration,
                    elapsedSec: Math.round((Date.now() - startTime) / 1000),
                    hasCopyBtn: snap.copyBtnsCount > 0,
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
        const root = document.querySelector('[data-testid="alice-chat"]') || document.body;
        const copyBtns = Array.from(root.querySelectorAll('button[data-testid="context-menu-copy-button"], button[aria-label="Копировать"]'))
            .filter((b) => b.offsetParent !== null && !b.closest('[data-testid="codeblock"]') && !b.closest('.Message_from_user'));
        const lastCopy = copyBtns[copyBtns.length - 1] || null;

        ${copyButtonText.toString()}
        let copiedText = await copyButtonText(lastCopy);
        let copyMethod = 'dom';

        if (copiedText && copiedText.trim()) {
            copyMethod = 'clipboard-button';
        } else {
            const nodes = Array.from(root.querySelectorAll('[data-testid="futuris-card-renderer-progressive-markdown"]'))
                .filter(node => !node.closest('.Message_from_user'));
            copiedText = nodes.at(-1)?.innerText?.trim() || '';

        }

        const intelBtn = document.querySelector(${JSON.stringify(INTEL_BTN_SEL)});
        const intelText = intelBtn ? (intelBtn.innerText || '').replace(/\\s+/g, ' ').trim() : '';
        const mode = intelText.replace(/^Интеллект:\\s*/i, '').trim() || intelText;

        const continueBtn = Array.from(root.querySelectorAll('button, [role="button"]')).find((b) => {
            if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'продолжить' || t === 'continue' || t === 'продолжить генерацию';
        });

        return {
            ok: true,
            text: copiedText,
            copyMethod,
            hasContinueBtn: Boolean(continueBtn),
            mode,
            url: window.location.href,
            copyButtonsCount: copyBtns.length,
        };
    })()`);

    if (!res?.ok || !res.text?.trim()) {
        throw new Error(res?.reason || 'EXTRACTION_ERROR: no final Alice answer');
    }

    const trunc = detectLikelyTruncation(res.text);
    return {
        ...res,
        needsContinue: Boolean(res.hasContinueBtn || trunc.truncated),
        truncationReason: res.hasContinueBtn ? 'continue_button_visible' : trunc.reason,
    };
}

export async function triggerContinue(page, timeoutSec = 420) {
    const baselineSnap = await page.evaluate(`(() => {
        const root = document.querySelector('[data-testid="alice-chat"]') || document.body;
        const copyBtns = Array.from(root.querySelectorAll('button[data-testid="context-menu-copy-button"], button[aria-label="Копировать"]'))
            .filter((b) => b.offsetParent !== null && !b.closest('[data-testid="codeblock"]') && !b.closest('.Message_from_user'));
        return {
            copyBtnsCount: copyBtns.length,
            assistantCount: root.querySelectorAll('[data-testid="futuris-card-renderer-progressive-markdown"]').length,
            bodyLen: (root.innerText || '').trim().length,
        };
    })()`).catch(() => ({ copyBtnsCount: 0, bodyLen: 0 }));

    const clickedBtn = await page.evaluateOnce(`(() => {
        const root = document.querySelector('[data-testid="alice-chat"]') || document.body;
        const continueBtn = Array.from(root.querySelectorAll('button, [role="button"]')).find((b) => {
            if (b.offsetParent === null || b.closest('[role="dialog"], [aria-modal="true"]')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'продолжить' || t === 'continue' || t === 'продолжить генерацию';
        });
        if (continueBtn) { continueBtn.click(); return true; }
        return false;
    })()`);

    if (clickedBtn) {
        const waitRes = await waitForResponse(page, { copyBtnsCount: Math.max(0, baselineSnap.copyBtnsCount - 1), bodyLen: baselineSnap.bodyLen }, timeoutSec);
        return { method: 'button', ...waitRes };
    }

    await submitPrompt(page, 'Continue where you stopped, in the same language, without repeating earlier text.');
    const waitRes = await waitForResponse(page, baselineSnap, timeoutSec);
    return { method: 'prompt', ...waitRes };
}
