import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { commandsFor } from '../plugins/_shared/commands.js';
import { provider } from '../plugins/gigachat/provider.js';

// Exercise the real plugin from navigation to extraction against a tiny fake DOM.
// No replacement of adapter methods, service calls or real browser state.
test('GigaChat sends exactly once and transfers an approved attachment before reading', async t => {
    t.mock.method(globalThis, 'setTimeout', callback => queueMicrotask(callback));
    const location = new URL('https://giga.chat/');
    const clipboard = { writeText: () => assert.fail('system clipboard write') };
    const sent = [];
    const attachmentRows = [];
    class DataTransfer {
        files = [];
        items = { add: file => this.files.push(file) };
    }
    class HTMLTextAreaElement {
        text = '';
        offsetParent = {};
        set value(text) { this.text = text; }
        get value() { return this.text; }
        getBoundingClientRect() { return { width: 100, height: 40 }; }
        focus() {}
        dispatchEvent() {}
    }
    const box = new HTMLTextAreaElement();
    const input = {
        dispatchEvent(event) {
            assert.equal(event.type, 'change');
            for (const file of this.files) {
                attachmentRows.push({ innerText: file.name, querySelector: () => null, getAttribute: () => 'id' });
            }
        },
    };
    const send = {
        offsetParent: {}, getAttribute: () => null,
        click() {
            assert.equal(attachmentRows.length, 1);
            sent.push(box.value);
            box.value = '';
            location.pathname = '/sessions/synthetic';
        },
    };
    const copy = { offsetParent: {}, click: () => clipboard.writeText('**Cedar**') };
    const assistant = {
        innerText: 'Cedar',
        querySelector: sel => sel.includes('MessageCopyButton') ? copy : null,
        querySelectorAll: () => [],
    };
    const document = {
        body: { innerText: '' }, visibilityState: 'visible',
        querySelector(sel) {
            if (sel.startsWith('textarea#chat-input')) return box;
            if (sel.includes('InputSubmitButton')) return send;
            if (sel.includes('PromptFormInputModeGigaButton')) return { getAttribute: () => 'true' };
            if (sel.startsWith('input[type="file"]')) return input;
            return null;
        },
        querySelectorAll(sel) {
            if (sel === '[data-attachment-id]') return attachmentRows;
            if (sel.includes('UserRow')) return sent;
            if (sel.includes('AssistantRow')) return sent.length ? [assistant] : [];
            return [];
        },
    };
    const context = vm.createContext({ document, location, window: { location }, navigator: { clipboard },
        performance, HTMLTextAreaElement, DataTransfer, File, atob, Event, setTimeout });
    const evaluate = async js => vm.runInContext(js, context);
    const page = { evaluate, evaluateOnce: evaluate, goto: async url => { location.href = url; } };
    const ask = commandsFor(provider).find(cmd => cmd.name === 'ask');
    const prompt = 'Return a train name.\nPreserve "quotes" and 中文.';
    const [row] = await ask.func(page, { prompt, new: true, model: 'fast', files: 'examples/schedule.md', timeout: 5 });
    assert.deepEqual(sent, [prompt]);
    assert.equal(input.files[0].name, 'schedule.md');
    assert.match(await input.files[0].text(), /Cedar/);
    assert.equal(row.text, '**Cedar**');
    assert.equal(row.filesCount, 1);
    assert.equal(row.url, 'https://giga.chat/sessions/synthetic');
    assert.equal(row.status, 'OK');
    assert.equal(row.mode, 'Быстрый ответ');
});
