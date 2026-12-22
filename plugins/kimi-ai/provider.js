import * as api from './utils.js';

export const provider = {
    site: 'kimi-ai',
    api,
    hosts: api.ALLOWED_KIMI_HOSTS,
    ensure: api.ensureOnKimi,
    state: api.getKimiState,
    busy: api.detectKimiBusy,
    prefix: 'chat/',
    route: /^\/chat\/[\w-]+\/?$/,
    content: `document.querySelectorAll('.chat-content-item-assistant').length > 0`,
    baseline: page => page.evaluate(`document.querySelectorAll('.chat-content-item-assistant').length`),
    modelHelp: 'Exact label from models',
    options: [{ name: 'reasoning', help: 'Require this displayed reasoning level; does not change it' }],
    models: api.listModels,
    async configure(page, args) {
        if (args.model) await api.selectModel(page, args.model);
        if (args.reasoning) {
            const { reasoning } = await api.getKimiState(page);
            if (args.reasoning !== reasoning) throw new Error('MODE_UNVERIFIED: observed ' + reasoning);
        }
        const notice = await api.detectAndDismissKimiModalError(page, false);
        if (notice.hasError) throw new Error('Kimi UI error: ' + notice.message);
    },
};
