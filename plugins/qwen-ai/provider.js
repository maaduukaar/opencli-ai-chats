import { comparison } from './comparison.js';
import * as api from './utils.js';

export const provider = {
    site: 'qwen-ai',
    comparison,
    api,
    hosts: api.ALLOWED_QWEN_HOSTS,
    ensure: api.ensureOnQwen,
    state: api.getQwenState,
    busy: api.detectQwenBusy,
    prefix: 'c/',
    route: /^\/c\/[\w-]+\/?$/,
    content: `document.querySelectorAll('.qwen-chat-message-assistant').length > 0`,
    baseline: page => page.evaluate(`document.querySelectorAll('.qwen-chat-message-assistant').length`),
    modelHelp: 'Exact label from models',
    options: [{ name: 'thinking', help: 'Thinking label (Russian UI aliases: auto | think | fast)' }],
    async models(page) {
        const { models, currentThink, thinkingModes } = await api.listModelsAndModes(page);
        return models.map(item => ({ ...item, currentThinking: currentThink, thinkingModes }));
    },
    async configure(page, args) {
        if (args.model) await api.selectModel(page, args.model);
        if (args.thinking) await api.selectThinking(page, args.thinking);
    },
};
