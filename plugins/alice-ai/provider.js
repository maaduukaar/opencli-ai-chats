import * as api from './utils.js';

export const provider = {
    site: 'alice-ai',
    api,
    hosts: api.ALLOWED_ALICE_HOSTS,
    ensure: api.ensureOnAlice,
    state: api.getAliceState,
    busy: api.detectAliceBusy,
    prefix: 'chat/',
    route: /^\/chats?\/[\w-]+\/?$/,
    content: `document.querySelectorAll('[data-testid="futuris-card-renderer-progressive-markdown"]').length > 0`,
    modelHelp: 'auto | expert',
    models: api.listModes,
    configure: (page, args) => api.selectMode(page, args.model),
    baseline: api.detectAliceBusy,
    readBaseline: current => ({
        copyBtnsCount: Math.max(0, current.copyBtnsCount - (current.isGenerating ? 0 : 1)),
        assistantCount: Math.max(0, current.assistantCount - 1),
        bodyLen: current.isGenerating ? 0 : Math.max(0, current.bodyLen - 200),
    }),
};
