import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { scopedPage } from '../plugins/_shared/page.js';
import { copyButtonText } from '../plugins/_shared/copy.js';

const reply = 'A final **answer**.\n\n```js\nconst x = 1;\n```';
const clipboardWrite = () => assert.fail('must not write to the system clipboard');
const clipboardProto = { writeText: clipboardWrite, write: clipboardWrite };

function simulate(provider) {
    const clipboard = Object.create(clipboardProto);
    const location = new URL('https://' + provider.hosts[0] + '/' + provider.prefix + 'test');
    let clicks = 0;
    const copy = {
        offsetParent: {}, closest: () => null,
        click() {
            clicks++;
            clipboard.writeText(reply);
        },
    };
    const part = {
        innerText: 'A final answer.', closest: () => null,
        classList: { contains: key => key === 'phase-answer' }, querySelectorAll: () => [],
    };
    const message = {
        closest: () => ({ dataset: { role: 'assistant' } }),
        nextElementSibling: { querySelector: () => copy },
        querySelector: sel => /Copy|container-copy/.test(sel) ? copy : null,
        querySelectorAll: sel => {
            if (sel === '.response-message-content') return [part];
            if (sel.includes('svg[name="Copy"]')) return [{ closest: () => copy }];
            return [];
        },
    };
    const document = {
        querySelector: () => null,
        querySelectorAll(sel) {
            if (sel.includes('context-menu-copy-button')) return [copy];
            if (sel === '.ds-message' || sel === '.qwen-chat-message-assistant'
                || sel === '.chat-content-item-assistant' || sel.includes('AssistantRow')) return [message];
            return [];
        },
    };
    document.body = document;
    const context = { document, navigator: { clipboard }, window: { location }, location, setTimeout };
    const raw = { evaluate: async js => vm.runInNewContext(js, context) };
    return { page: scopedPage(raw, provider.hosts), clipboard, clicks: () => clicks };
}

for (const site of ['alice-ai', 'deepseek-ai', 'gigachat', 'kimi-ai', 'qwen-ai']) {
    const { provider } = await import('../plugins/' + site + '/provider.js');
    test(site + ' runs the actual browser extractor and restores clipboard methods', async () => {
        const { page, clipboard, clicks } = simulate(provider);
        const result = await provider.api.extractLastAssistantResponse(page);
        assert.equal(result.text, reply);
        assert.equal(result.copyMethod, 'clipboard-button');
        assert.equal(result.needsContinue, false);
        assert.equal(clicks(), 1);
        assert.equal(clipboard.writeText, clipboardWrite);
        assert.equal(clipboard.write, clipboardWrite);
        assert.equal(Object.hasOwn(clipboard, 'write'), false);
    });
}

test('clipboard hook restores own properties even if the Copy button throws', async () => {
    const clipboard = { writeText: clipboardWrite };
    const before = Object.getOwnPropertyDescriptors(clipboard);
    const capture = vm.runInNewContext('(' + copyButtonText.toString() + ')', { navigator: { clipboard } });
    assert.equal(await capture({ click() { throw new Error('detached'); } }), null);
    assert.deepEqual(Object.getOwnPropertyDescriptors(clipboard), before);
});
