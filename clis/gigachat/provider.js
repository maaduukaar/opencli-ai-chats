import * as api from './utils.js';

export const provider = {
    site: 'gigachat',
    api,
    hosts: api.ALLOWED_GIGA_HOSTS,
    ensure: api.ensureOnGigaChat,
    state: api.getGigaChatState,
    busy: api.detectGigaChatBusy,
    prefix: 'sessions/',
    route: /^\/sessions\/[\w-]+\/?$/,
    content: `document.querySelectorAll('[class*="MessageItem-styled__AssistantRow"]').length > 0`,
    baseline: page => page.evaluate(`document.querySelectorAll('[class*="MessageItem-styled__AssistantRow"]').length`),
    modelHelp: 'fast | reasoning',
    warmUp: true,
    maxFiles: 2,
    async models(page) {
        const state = await api.getGigaChatState(page);
        return [
            { name: 'fast', description: 'Быстрый ответ', selected: state.fastChecked },
            { name: 'reasoning', description: 'Продуманный ответ', selected: state.reasoningChecked },
        ];
    },
    async configure(page, args, state) {
        await api.checkConsent(page);
        if (!args.model) return;
        const active = Boolean(state.userMessages || state.assistantMessages || /\/sessions\//.test(state.url));
        await api.selectMode(page, args.model, { verifyOnly: active });
    },
};
