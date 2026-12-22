import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { commandsFor } from '../plugins/_shared/commands.js';
import { scopedPage } from '../plugins/_shared/page.js';
import { provider } from '../plugins/qwen-ai/provider.js';
import { comparisonContext, resolveComparison } from '../plugins/qwen-ai/comparison.js';
import { waitForResponse } from '../plugins/qwen-ai/utils.js';
import { runAutoContinueLoop } from '../plugins/_shared/ai-chat-utils.js';

const commands = Object.fromEntries(commandsFor(provider).map(c => [c.name, c.func]));
const deadline = () => Date.now() + 15000;

function setup(t) {
    const saved = { ...process.env };
    for (const key of ['OPENCLI_QWEN_COMPARISON', 'OPENCLI_QWEN_JUDGE']) {
        delete process.env[key];
        t.after(() => { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; });
    }
    t.mock.method(globalThis, 'setTimeout', fn => queueMicrotask(fn));
    const location = new URL('https://chat.qwen.ai/c/sample');
    const group = {};
    const question = { innerText: 'What is 3 + 4?' };
    const ui = { votes: [], active: true, question, location };
    const visible = { getClientRects: () => [{}] };
    function card(index, text) {
        const body = { innerText: text, querySelectorAll: () => [], querySelector: () => null, contains: () => false };
        const button = {
            ...visible, getAttribute: () => null, classList: { contains: key => key === 'smrm-card__prefer-btn' },
            closest: () => null,
            click() {
                ui.votes.push(index);
                if (!ui.stuck) ui.active = false;
            },
        };
        return {
            ...visible, body, button, closest: () => group,
            querySelector(selector) {
                if (selector === '.smrm-card__content') return body;
                if (selector === '.smrm-card__header') return { innerText: 'Ответ ' + index };
                return null;
            },
            querySelectorAll: () => [button],
        };
    }
    // The UI can present the cards in the opposite DOM order.
    const cards = [card(2, '7'), card(1, '8')];
    const document = {
        body: { innerText: '' }, visibilityState: 'visible',
        querySelector: () => null,
        querySelectorAll(selector) {
            if (selector.startsWith('.smrm-card')) return ui.active ? cards : [];
            if (selector === '.qwen-chat-message-user') return [question];
            return [];
        },
    };
    const sandbox = { location, document, getComputedStyle: () => ({ visibility: 'visible' }) };
    const raw = {
        async evaluate(js) {
            if (js.includes('hasContinueBtn: Boolean(continueBtn)')) return {
                hasAbComparison: ui.active, assistantCount: 1, text: ui.active ? 'pending' : 'selected',
                hasCopyBtn: !ui.active, isGenerating: false,
            };
            return vm.runInNewContext(js, sandbox);
        },
        async evaluateOnce(js) {
            ui.beforeClick?.();
            return vm.runInNewContext(js, sandbox);
        },
    };
    return { ui, raw, cards, page: scopedPage(raw, provider.hosts) };
}

test('default stays manual, per-call choice overrides environment, bad settings fail closed', async t => {
    const { page, ui } = setup(t);
    assert.equal(comparisonContext({}).mode, 'manual');
    process.env.OPENCLI_QWEN_COMPARISON = 'first';
    assert.equal(comparisonContext({}).mode, 'first');
    await assert.rejects(waitForResponse(page, 0, 10, comparisonContext({ comparison: 'manual' })), /COMPARISON_REQUIRED/);
    assert.throws(() => comparisonContext({ comparison: 'auto' }), /Invalid/);
    process.env.OPENCLI_QWEN_JUDGE = 'invalid';
    assert.throws(() => comparisonContext({ comparison: 'agent' }), /JSON array/);
    assert.deepEqual(ui.votes, []);
});

test('first selects the numbered first card only once and waits for the final answer', async t => {
    const { page, ui } = setup(t);
    const context = comparisonContext({ comparison: 'first' });
    const result = await waitForResponse(page, 0, 25, context);
    assert.equal(result.completed, true);
    assert.deepEqual(ui.votes, [1]);
    assert.equal(context.decisions[0].choice, 1);
    assert.equal(context.decisions[0].mode, 'first');
});

test('agent returns both answers without voting, then applies its explicit decision to that pair', async t => {
    const { page, ui, raw } = setup(t);
    const { pending } = await waitForResponse(page, 0, 25, comparisonContext({ comparison: 'agent' }));
    assert.equal(pending.status, 'COMPARISON_PENDING');
    assert.deepEqual(Array.from(pending.answers), ['8', '7']);
    assert.equal(pending.question, ui.question.innerText);
    const [preview] = await commands.choose(raw, { review: true, comparison: 'first' });
    assert.equal(preview.status, 'PREVIEW');
    assert.equal(preview.pair, pending.pair);
    assert.deepEqual(ui.votes, []);
    const [result] = await commands.choose(raw, { pair: pending.pair, choice: '2' });
    assert.equal(result.status, 'CHOICE_CONFIRMED');
    assert.deepEqual(ui.votes, [2]);
    await assert.rejects(commands.choose(raw, { pair: pending.pair, choice: '2' }), /COMPARISON_CHANGED/);
    assert.deepEqual(ui.votes, [2]);
});

test('a changed question, changed answers or invalid choice never trigger a click', async t => {
    const { raw, ui, cards } = setup(t);
    const [{ pair }] = await commands.choose(raw, { review: true });
    await assert.rejects(commands.choose(raw, { choice: '2' }), /--pair/);
    await assert.rejects(commands.choose(raw, { choice: '3', pair }), /--choice/);
    cards[0].body.innerText = 'new answer';
    await assert.rejects(commands.choose(raw, { choice: 1, pair }), /COMPARISON_CHANGED/);
    cards[0].body.innerText = '7';
    ui.beforeClick = () => { ui.question.innerText = 'Different turn'; };
    await assert.rejects(commands.choose(raw, { choice: 2, pair }), /COMPARISON_CHANGED/);
    assert.deepEqual(ui.votes, []);
});

test('a switch to another tab conversation before decision is rejected', async t => {
    const { page, ui } = setup(t);
    const context = comparisonContext({ comparison: 'first' });
    context.expected = { turn: 1, question: ui.question.innerText, url: 'https://chat.qwen.ai/c/elsewhere' };
    await assert.rejects(resolveComparison(page, context, deadline()), /COMPARISON_CHANGED/);
    assert.deepEqual(ui.votes, []);
});

test('a configured judge receives the task and answers on stdin and can select number two', async t => {
    const { page, ui } = setup(t);
    process.env.OPENCLI_QWEN_JUDGE = JSON.stringify([process.execPath, '-e', `
        const data = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
        if (data.prompt !== 'What is 3 + 4?' || data.answers.length !== 2) process.exit(1);
        console.log(JSON.stringify({choice: data.answers.indexOf(String(3 + 4)) + 1}));
    `]);
    const context = comparisonContext({ comparison: 'agent' }, ui.question.innerText);
    await resolveComparison(page, context, deadline());
    assert.deepEqual(ui.votes, [2]);
    assert.equal(context.decisions[0].mode, 'agent');
});

test('judge failure or abstention never falls back to the first option', async t => {
    const { page, ui } = setup(t);
    for (const code of ['process.exit(2)', 'console.log("not JSON")', 'console.log(JSON.stringify({choice:null}))']) {
        process.env.OPENCLI_QWEN_JUDGE = JSON.stringify([process.execPath, '-e', code]);
        await assert.rejects(resolveComparison(page, comparisonContext({ comparison: 'agent' }), deadline()), /COMPARISON_REQUIRED/);
    }
    assert.deepEqual(ui.votes, []);
});

test('if dismissal is not confirmed, no second click is attempted', async t => {
    const { page, ui } = setup(t);
    ui.stuck = true;
    let now = Date.now();
    t.mock.method(Date, 'now', () => (now += 500));
    await assert.rejects(resolveComparison(page, comparisonContext({ comparison: 'first' }), deadline()), /COMPARISON_UNCONFIRMED/);
    assert.deepEqual(ui.votes, [1]);
});

test('a pending agent decision during continuation preserves the existing partial response', async () => {
    const pending = { status: 'COMPARISON_PENDING' };
    const result = await runAutoContinueLoop({}, { text: 'earlier', needsContinue: true }, {
        autoContinue: true, startedAt: Date.now(), timeoutSec: 90,
        triggerContinueFn: async () => ({ pending }), extractFn: () => assert.fail('not yet selected'),
    });
    assert.equal(result.fullText, 'earlier');
    assert.equal(result.pending, pending);
    assert.equal(result.continueCount, 1);
});

test('judge example evaluates through the configured loopback API, not a shell', async t => {
    const { page, ui } = setup(t);
    const mock = `globalThis.fetch = async (url, options) => {
        const request = JSON.parse(options.body);
        if (url !== 'http://127.0.0.1:11434/api/chat' || options.redirect !== 'error' ||
            request.stream !== false || request.model !== 'fixture') throw new Error();
        const task = JSON.parse(request.messages[1].content);
        if (task.answers[1] !== '7') throw new Error();
        return {ok:true, json:async () => ({message:{content:'{"choice":2}'}})};
    }`;
    process.env.OPENCLI_QWEN_JUDGE = JSON.stringify([process.execPath, '--import',
        'data:text/javascript,' + encodeURIComponent(mock), 'examples/ollama-judge.mjs', 'fixture']);
    await resolveComparison(page, comparisonContext({ comparison: 'agent' }), deadline());
    assert.deepEqual(ui.votes, [2]);
});

test('read never selects a card even with an automatic session setting', async t => {
    const { ui, raw } = setup(t);
    process.env.OPENCLI_QWEN_COMPARISON = 'first';
    const fake = { ...provider, ensure: async () => {}, busy: async () => ({ busy: true, assistantCount: 1, userCount: 1 }) };
    const read = commandsFor(fake).find(cmd => cmd.name === 'read');
    await assert.rejects(read.func(raw, {}), /COMPARISON_REQUIRED/);
    assert.deepEqual(ui.votes, []);
});
