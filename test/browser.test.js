import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {trackSubmission, failureStatus} from '../plugins/_shared/diagnostics.js';
import {computeRemainingTimeoutSec, ensureTabFocused, withFocusLock, isAllowedHost, runAutoContinueLoop, ResponseObservation, responseTiming} from '../plugins/_shared/ai-chat-utils.js';
import {extractLastAssistantResponse as qwenResponse, selectModel as qwenSelectModel, submitPrompt as qwenSubmit, waitForResponse as waitForQwen} from '../plugins/qwen-ai/utils.js';
import {submitPrompt as deepseekSubmit, getDeepSeekState} from '../plugins/deepseek-ai/utils.js';
import {submitPrompt as aliceSubmit} from '../plugins/alice-ai/utils.js';
import {waitForResponse as waitForKimi, detectAndDismissKimiModalError} from '../plugins/kimi-ai/utils.js';

const answer = 'A finished response.';

test('deadline never gives exhausted phases extra time', () => {
    assert.throws(() => computeRemainingTimeoutSec(Date.now()-5000, 2), /TIMEOUT/);
    assert.ok(computeRemainingTimeoutSec(Date.now(), 2, 45, 30) <= 2);
});

test('network evidence for the requested turn does not require DOM user bubbles or resending', async () => {
    let clicks = 0;
    const page = {
        evaluate: async js => {
            new vm.Script(js);
            if (js.includes('document.elementFromPoint')) return {ok:true, x:20, y:30, time:100};
            if (js.includes('focus') && js.includes('vis: document') && !js.includes('completion:'))
                return {url:'https://chat.deepseek.com', vis:'visible', focused:true};
            if (js.includes('nativeSetter') || js.includes('box.value') && !js.includes('completion:')) return {ok:true};
            if (js.includes('completion:')) return {url:'https://chat.deepseek.com/a/chat/s/123', count:0, session:true, completion:true};
            if (js.includes('ds-toast')) return null;
            return {ok:true, count:0};
        },
        nativeClick: async (x,y) => {assert.deepEqual([x,y],[20,30]); clicks++;}
    };
    assert.equal((await deepseekSubmit(page, 'test')).ok,true);
    assert.equal(clicks,1);
    assert.equal(isAllowedHost('https://chat.deepseek.com.example.com', ['chat.deepseek.com']),false);
});

test('Alice stops before sending in a hidden window', async () => {
    const page = {evaluate:async () => ({vis:'hidden',focused:false}), evaluateOnce:async () => assert.fail('unexpected click')};
    await assert.rejects(aliceSubmit(page,'test'), /FOCUS_REQUIRED/);
});

test('focus selects only the assigned tab in a multi-tab session', async () => {
    let active = false, selected;
    const page = {getActivePage:()=>'ours', tabs:async()=>[{page:'other',active:true},{page:'ours',active:false}],
        selectTab:async id=>{selected=id;active=true;},evaluate:async()=>({vis:active?'visible':'hidden',focused:active})};
    await ensureTabFocused(page);
    assert.equal(selected,'ours');
});

test('Qwen never extracts a reasoning-only assistant turn', async () => {
    const reasoning = {classList:new Set(['phase-thinking']),closest:()=>null,innerText:'Предварительный ответ'};
    reasoning.classList.contains = reasoning.classList.has;
    const last = {querySelectorAll:()=>[reasoning]};
    const page = {evaluate:js=>vm.runInNewContext(js,{document:{querySelector:()=>null,querySelectorAll:()=>[last]}})};
    await assert.rejects(qwenResponse(page), /No final answer phase/);
});

test('DeepSeek state recognises assistant markup independent of class count', async () => {
    const msg = assistant => ({closest:()=>null,querySelector:()=>assistant ? {} : null});
    const document = {querySelectorAll:s=>s==='.ds-message'?[msg(false),msg(true)]:[],querySelector:()=>null};
    const result = await getDeepSeekState({evaluate:js=>vm.runInNewContext(js,{document,window:{location:{href:'about:blank'}}})});
    assert.equal(result.assistantMessages,1);
    assert.equal(result.userMessages,1);
});

test('continuation appends a new turn and replaces only an extended last turn', async () => {
    const parts = [{text:'two',needsContinue:true},{text:'two plus',needsContinue:false}];
    const methods = ['prompt','button'];
    const run = await runAutoContinueLoop({}, {text:'one',needsContinue:true}, {
        autoContinue:true,startedAt:Date.now(),timeoutSec:90,
        triggerContinueFn:async()=>({method:methods.shift()}),extractFn:async()=>parts.shift()});
    assert.equal(run.fullText,'one\n\ntwo plus');
});

test('response time ends at the first confirmed idle sample of the final text', () => {
    const observation = new ResponseObservation();
    observation.observe('part', false, 2000);
    observation.observe('part', true, 4000);
    assert.equal(observation.idleSinceMs, null);
    observation.observe('part', false, 6000);
    observation.observe('final', false, 67300);
    observation.observe('final', false, 70300);
    assert.equal(observation.sawGeneration, true);
    assert.deepEqual(responseTiming(1000, observation.idleSinceMs), {
        submittedAt: '1970-01-01T00:00:01.000Z', completedAt: '1970-01-01T00:01:07.300Z', responseTimeSec: 66,
    });
    assert.equal(responseTiming(1000, null).responseTimeSec, null);
    assert.equal(responseTiming(null, 67300).responseTimeSec, null);
});

test('Qwen measures from the browser click through observed generation', async t => {
    t.mock.method(globalThis, 'setTimeout', callback => queueMicrotask(callback));
    let clicks = 0;
    const button = {offsetParent: {}, classList: new Set(), getAttribute: () => null, click: () => clicks++};
    button.classList.contains = button.classList.has;
    const samples = [
        {text: 'partial', isGenerating: true},
        ...Array(3).fill({text: 'finished', isGenerating: false}),
    ];
    const page = {
        evaluateOnce: async js => vm.runInNewContext(js, {
            document: {querySelector: () => button},
            performance: {timeOrigin: 3000, now: () => 700},
        }),
        evaluate: async js => {
            if (js.includes('HTMLTextAreaElement')) return {ok:true};
            if (js.includes("querySelectorAll('.qwen-chat-message-user').length")) return clicks;
            if (js.includes('hasContinueBtn: Boolean(continueBtn)'))
                return {assistantCount:1, hasCopyBtn:true, ...samples.shift()};
            return null;
        },
    };
    const {submittedAtMs} = await qwenSubmit(page, 'test');
    const end = await waitForQwen(page, 0, 2);
    assert.equal(submittedAtMs, 3700);
    assert.equal(clicks, 1);
    assert.equal(end.sawGeneration, true);
    assert.ok(end.completedAtMs >= submittedAtMs);
    assert.equal(samples.length, 0);
});

test('Qwen restores foreground once for a hidden stalled turn', async t => {
    t.mock.method(globalThis, 'setTimeout', callback => queueMicrotask(callback));
    let now = Date.now();
    t.mock.method(Date, 'now', () => (now += 10_000));
    let foregroundCalls = 0;
    const page = {
        cdp: async method => {
            assert.equal(method, 'Page.bringToFront');
            foregroundCalls++;
        },
        evaluate: async js => {
            new vm.Script(js);
            if (js.includes('focused: document.hasFocus()'))
                return { vis: foregroundCalls ? 'visible' : 'hidden', focused: Boolean(foregroundCalls) };
            if (js.includes('hidden: document.visibilityState')) return {
                assistantCount: 1, text: foregroundCalls ? answer : '',
                hasCopyBtn: Boolean(foregroundCalls), isGenerating: !foregroundCalls,
                hidden: !foregroundCalls, progress: foregroundCalls ? answer.length : 0,
            };
            return null;
        },
    };
    const end = await waitForQwen(page, 0, 240);
    assert.equal(end.completed, true);
    assert.equal(foregroundCalls, 1);
});

test('Kimi finishes an idle response without a Copy action, after the last text change', async t => {
    t.mock.method(globalThis, 'setTimeout', callback => queueMicrotask(callback));
    const sample = {assistantCount:1, text:'Готовый ответ', hasCopy:false, composerIdle:true};
    const samples = [
        ...Array(8).fill({...sample, isGenerating:true}),
        ...Array(7).fill({...sample, isGenerating:false}),
    ];
    const page = {
        evaluate: async js => {
            new vm.Script(js);
            if (js.includes('composerIdle,')) {
                assert.ok(samples.length, 'wait should finish after the stable idle observations');
                return samples.shift();
            }
            return {blocked:false, hasError:false};
        },
    };
    const result = await waitForKimi(page, 0, 2);
    assert.equal(result.completed, true);
    assert.equal(result.hasCopyBtn, false);
    assert.ok(result.completedAtMs);
    assert.equal(samples.length, 0);
});

test('continuation keeps the original send and uses only a finished final turn', async () => {
    const opts = {autoContinue:true, startedAt:Date.now(), timeoutSec:90, completedAtMs:10000,
        triggerContinueFn: async () => ({method:'prompt', completedAtMs:43000}),
        extractFn: async () => ({text:'final', needsContinue:false})};
    const first = {text:'one', needsContinue:true};
    const result = await runAutoContinueLoop({}, first, opts);
    assert.equal(responseTiming(1000, result.completedAtMs).responseTimeSec, 42);
    assert.equal((await runAutoContinueLoop({}, first, {...opts, autoContinue:false})).completedAtMs, null);
    await assert.rejects(runAutoContinueLoop({}, first, {...opts, triggerContinueFn:async () => ({timedOut:true})}), /TIMEOUT/);
});

test('queue, CAPTCHA, quota and uncertain submission retain distinct outcomes', async () => {
    assert.equal(failureStatus(new Error('Kimi: приоритетную очередь')), 'QUEUE_EXCLUDED');
    assert.equal(failureStatus(new Error('Kimi UI error: Бесплатная квота исчерпана. Сброс — 12-18. Перейти на другой план')), 'QUOTA_LIMIT');
    assert.equal(failureStatus(new Error('Qwen UI error: Вы достигли лимита для Qwen4-Max. Лимит обновится: 9 дек., 19:27.')), 'QUOTA_LIMIT');
    assert.equal(failureStatus(new Error('Alice UI quota error: Достигнут лимит эксперта. Лимит обновится через 3 часа')), 'QUOTA_LIMIT');
    assert.equal(failureStatus(new Error('Access Verification')), 'CAPTCHA_BLOCKED');
    const fake = {evaluate:async()=>({url:'https://example.invalid/'})};
    await assert.rejects(trackSubmission(fake, async () => {throw new Error('SUBMIT_UNCONFIRMED')}), /SUBMIT_UNCONFIRMED/);
});

test('withFocusLock serializes concurrent callers and reclaims stale PID locks', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-lock-'));
    const lockPath = path.join(dir, 'test.lock');
    try {
        fs.writeFileSync(lockPath, JSON.stringify({ pid: 99999999, token: 'dead', createdAt: 0 }), 'utf8');
        const trace = [];
        await Promise.all([
            withFocusLock(async () => {
                trace.push('a-start');
                await new Promise(r => setTimeout(r, 40));
                trace.push('a-end');
            }, { lockPath }),
            withFocusLock(async () => {
                trace.push('b-start');
                await new Promise(r => setTimeout(r, 10));
                trace.push('b-end');
            }, { lockPath }),
        ]);
        const validOrder =
            JSON.stringify(trace) === JSON.stringify(['a-start', 'a-end', 'b-start', 'b-end']) ||
            JSON.stringify(trace) === JSON.stringify(['b-start', 'b-end', 'a-start', 'a-end']);
        assert.equal(validOrder, true, 'Unexpected trace: ' + JSON.stringify(trace));
        assert.equal(fs.existsSync(lockPath), false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('Qwen leaves preference votes to the user', async t => {
    t.mock.method(globalThis, 'setTimeout', callback => queueMicrotask(callback));
    const page = {evaluate: async js => js.includes('hasContinueBtn: Boolean(continueBtn)') ? {hasAbComparison:true} : null};
    await assert.rejects(waitForQwen(page, 0, 10), /COMPARISON_REQUIRED/);
});

test('Kimi detects composer free quota banner as QUOTA_LIMIT', async () => {
    const bar = { offsetParent: {}, innerText: 'Бесплатная квота исчерпана. Сброс — 12-18. Перейти на другой план' };
    const page = {
        evaluate: async js => vm.runInNewContext(js, {
            document: {
                querySelectorAll: s => s.includes('.chat-input-bar') ? [bar] : [],
            },
        }),
    };
    const res = await detectAndDismissKimiModalError(page, true);
    assert.equal(res.hasError, true);
    assert.equal(res.kind, 'quota');
    assert.equal(failureStatus(new Error('Kimi UI error: ' + res.message)), 'QUOTA_LIMIT');
});

test('ensureTabFocused grants document focus via nativeClick on an unfocused visible tab', async () => {
    let focused = false;
    let clickedPt = null;
    const page = {
        getActivePage: () => 'ds1',
        tabs: async () => [{ page: 'ds1', active: true, url: 'https://chat.deepseek.com/' }],
        evaluate: async js => {
            if (js.includes('visibilityState') && js.includes('hasFocus')) {
                return { url: 'https://chat.deepseek.com/', vis: 'visible', focused };
            }
            if (js.includes('elementFromPoint')) return { x: 8, y: 8 };
            return null;
        },
        nativeClick: async (x, y) => {
            clickedPt = [x, y];
            focused = true;
        },
    };
    const ev = await ensureTabFocused(page);
    assert.deepEqual(clickedPt, [8, 8]);
    assert.equal(ev.after.focused, true);
});

test('Qwen selects models in narrow mobile h5 layout (.mms-trigger / .mms-list__item)', async t => {
    t.mock.method(globalThis, 'setTimeout', callback => queueMicrotask(callback));
    let currentName = 'Qwen3.7-Plus';
    const mmsTrigger = { click() {} };
    const item4 = {
        querySelector: s => s.includes('name-text') ? { innerText: 'Qwen4-Max' } : null,
        click() { currentName = 'Qwen4-Max'; },
    };
    const page = {
        evaluate: async js => vm.runInNewContext(js, {
            document: {
                querySelector: s => {
                    if (s.includes('.mms-trigger__name')) return { innerText: currentName };
                    if (s.includes('.mms-trigger')) return mmsTrigger;
                    return null;
                },
                querySelectorAll: s => s.includes('.mms-list__item') ? [item4] : [],
            },
            setTimeout,
        }),
    };
    const res = await qwenSelectModel(page, 'Qwen4-Max');
    assert.equal(res.ok, true);
    assert.equal(res.model, 'Qwen4-Max');
});
