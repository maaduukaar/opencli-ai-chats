import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { commandsFor } from '../plugins/_shared/commands.js';
import { scopedPage } from '../plugins/_shared/page.js';
import { checkConsent } from '../plugins/gigachat/utils.js';
import { recordSubmit, trackSubmission } from '../plugins/_shared/diagnostics.js';
import {
    detectLikelyTruncation, isAllowedHost, parseFileList, runAutoContinueLoop, stageFileInBrowser,
} from '../plugins/_shared/ai-chat-utils.js';

const manifest = JSON.parse(fs.readFileSync(new URL('../opencli-plugin.json', import.meta.url)));
const hosts = ['chat.example.org'];
const url = 'https://chat.example.org/chat/abc';
const page = { evaluate: async () => url };

function tempDir(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function fake(overrides = {}) {
    const trace = [];
    const provider = {
        site: 'demo', hosts, route: /^\/chat\/[\w-]+$/, prefix: 'chat/', content: 'true',
        ensure: async () => trace.push('ensure'),
        configure: async () => trace.push('configure'),
        state: async () => ({ url, model: 'A' }),
        busy: async () => ({ busy: false, assistantCount: 1 }),
        baseline: async () => 0,
        api: {
            waitForComposer: async () => {},
            startNewChat: async () => trace.push('new'),
            attachFiles: async (_, files) => { trace.push('upload'); return { count: files.length }; },
            fillPrompt: async () => trace.push('fill'),
            submitPrompt: async () => { trace.push('send'); return { submittedAtMs: 1000 }; },
            waitForResponse: async () => ({ completedAtMs: 4000 }),
            triggerContinue: async () => { trace.push('continue'); return { method: 'button' }; },
            extractLastAssistantResponse: async () => ({ url, model: 'A', text: 'reply', needsContinue: false }),
        },
        ...overrides,
    };
    const commands = Object.fromEntries(commandsFor(provider).map(cmd => [cmd.name, cmd.func]));
    return { commands, trace, provider };
}

for (const [site, { path: folder }] of Object.entries(manifest.plugins)) {
    const { provider } = await import('../' + folder + '/provider.js');
    test(site + ' exposes the common API and all write previews are inert', async () => {
        const cmds = commandsFor(provider);
        assert.equal(provider.site, site);
        const expected = ['ask', 'continue', 'models', 'new', 'read', 'status'];
        if (site === 'qwen-ai') expected.push('choose');
        assert.deepEqual(cmds.map(c => c.name).sort(), expected.sort());
        for (const cmd of cmds.filter(c => c.access === 'write' && c.name !== 'choose')) {
            const [row] = await cmd.func({}, { review: true, prompt: 'preview' });
            assert.equal(row.status, 'PREVIEW');
        }
        assert.equal(cmds.find(c => c.name === 'read').args.some(a => a.name === 'auto-continue'), false);
        assert.ok(provider.route.test('/' + provider.prefix + '123-abc'));
        for (const fn of [provider.state, provider.busy, provider.models, provider.configure, provider.baseline,
            provider.api.waitForComposer, provider.api.submitPrompt, provider.api.waitForResponse,
            provider.api.triggerContinue, provider.api.attachFiles, provider.api.extractLastAssistantResponse]) {
            assert.equal(typeof fn, 'function');
        }
    });
}

test('every provider rejects another service, insecure origins, credentials, ports and hostname suffixes', () => {
    for (const bad of ['http://chat.example.org', 'https://chat.example.org:123', 'https://user@chat.example.org',
        'https://chat.example.org.evil.invalid', 'https://other.example.org', 'about:blank']) {
        assert.equal(isAllowedHost(bad, hosts), false);
    }
    assert.equal(isAllowedHost(url, hosts), true);
});

test('a redirect between file chunks cannot stage file contents on a different origin', async t => {
    const file = path.join(tempDir(t), 'data.txt');
    fs.writeFileSync(file, 'a'.repeat(256 * 1024));
    const context = { window: {}, location: new URL(url) };
    let calls = 0;
    const scoped = scopedPage({ evaluate: async js => {
        if (++calls === 3) context.location = new URL('https://untrusted.invalid/');
        return vm.runInNewContext(js, context);
    } }, hosts);
    await assert.rejects(stageFileInBrowser(scoped, file), /Unexpected chat origin/);
    assert.equal(context.window.__opencliFiles.default.chunks.length, 1);
});

test('consent barrier never clicks an agreement or continue button', async () => {
    const modal = { getClientRects: () => [1], innerText: 'Пользовательское соглашение' };
    const document = { querySelectorAll: () => [modal] };
    await assert.rejects(checkConsent({ evaluate: async js => vm.runInNewContext(js, { document }) }), /CONSENT_REQUIRED/);
});

test('attachment paths are unambiguous, prompt files are UTF-8, prepare uploads but never sends', async t => {
    const dir = tempDir(t);
    const files = ['文档;1.txt', 'brief, 2.md'].map(name => path.join(dir, name));
    for (const f of files) fs.writeFileSync(f, 'Привет');
    assert.deepEqual(parseFileList(JSON.stringify(files)), files);
    assert.throws(() => parseFileList('[false]'), /Invalid/);
    const { commands, trace } = fake();
    const [row] = await commands.ask(page, { 'prompt-file': files[0], files: JSON.stringify(files), 'prepare-only': true });
    assert.equal(row.status, 'PREPARED_NOT_SENT');
    assert.deepEqual(trace, ['ensure', 'configure', 'upload', 'fill']);
});

test('ask writes a complete reply once; an output conflict stops before another send', async t => {
    const out = path.join(tempDir(t), 'reply.md');
    const { commands, trace } = fake();
    const [row] = await commands.ask(page, { prompt: 'hi', new: true, out });
    assert.equal(row.status, 'OK');
    assert.equal(row.responseTimeSec, 3);
    assert.equal(fs.readFileSync(out, 'utf8'), 'reply');
    await assert.rejects(commands.ask(page, { prompt: 'hi', out }), /OUTPUT_CONFLICT/);
    assert.deepEqual(trace, ['ensure', 'new', 'configure', 'send']);
});

test('read is never a new send and does not invent response times', async () => {
    const { commands, trace } = fake();
    const [row] = await commands.read({ ...page, goto: async () => {} }, { conv: 'abc', 'auto-continue': true });
    assert.equal(row.text, 'reply');
    assert.equal(row.responseTimeSec, null);
    assert.deepEqual(trace, []);
    async function run(conv, actual) {
        return commands.read({ goto: async () => {}, evaluate: async () => actual }, { conv });
    }
    await assert.rejects(run('https://other.invalid/chat/abc', url), /allowed hosts/);
    await assert.rejects(run('https://chat.example.org/settings', url), /Invalid conversation path/);
    await assert.rejects(run('abc', url + 'wrong'), /redirected/);
});

test('an existing draft or attachment prevents an accidental send', async () => {
    for (const state of [{ promptLen: 1 }, { attachmentsCount: 1 }, { chips: [{}] }]) {
        const { commands, trace } = fake({ state: async () => state });
        await assert.rejects(commands.ask(page, { prompt: 'test' }), /Existing draft/);
        assert.ok(!trace.includes('send'));
    }
});

test('an unconfirmed click is not automatically retried and error URLs drop query strings', async () => {
    const currentPage = { evaluate: async () => url + '?secret=123' };
    let count = 0;
    await assert.rejects(trackSubmission(currentPage, async () => {
        recordSubmit(currentPage, { phase: 'clicked' });
        count++;
        throw new Error('bridge disconnected');
    }), err => err.message.includes('[SUBMIT_UNCONFIRMED]') && !err.message.includes('secret'));
    assert.equal(count, 1);
});

test('fences spanning two messages close without sending an unnecessary extra turn', async () => {
    const first = { text: '```js\nfoo()', needsContinue: true };
    const next = { text: 'bar()\n```', needsContinue: true, truncationReason: 'unclosed_code_fence' };
    const run = await runAutoContinueLoop({}, first, {
        startedAt: Date.now(), timeoutSec: 100, autoContinue: true,
        triggerContinueFn: async () => ({ method: 'prompt', completedAtMs: 4000 }), extractFn: async () => next,
    });
    assert.equal(run.continueCount, 1);
    assert.equal(run.completedAtMs, 4000);
    assert.equal(detectLikelyTruncation(run.fullText).truncated, false);
    assert.equal(detectLikelyTruncation('~~~~py\nx\n~~~').truncated, true);
});
