import * as api from './utils.js';

export const provider = {
    site: 'deepseek-ai',
    api,
    hosts: api.ALLOWED_DEEPSEEK_HOSTS,
    ensure: api.ensureOnDeepSeek,
    state: api.getDeepSeekState,
    busy: api.detectDeepSeekBusy,
    prefix: 'a/chat/s/',
    route: /^\/a\/chat\/s\/[\w-]+\/?$/,
    content: `document.querySelectorAll('.ds-message').length > 0`,
    baseline: page => page.evaluate(`document.querySelectorAll('.ds-message').length`),
    modelHelp: 'standard | deepthink (V3/R1 are mode aliases, not model version guarantees)',
    options: [
        { name: 'search', choices: ['on', 'off'], help: 'Switch web search on or off; omitted leaves it unchanged' },
    ],
    async models(page) {
        const state = await api.getDeepSeekState(page);
        return [
            { name: 'standard', description: 'DeepThink off', selected: !state.deepThink },
            { name: 'deepthink', description: 'DeepThink on', selected: state.deepThink },
        ];
    },
    async configure(page, args) {
        if (args.model) await api.applyModelChoice(page, args.model);
        if (args.search != null) await api.setToggleByPattern(page, 'search', args.search === 'on');
    },
    readBaseline: current => Math.max(0, current.msgCount - Number(current.assistantCount > 0)),
};
