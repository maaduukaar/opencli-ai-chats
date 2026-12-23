import fs from 'node:fs';
import {
    DEFAULT_ASK_TIMEOUT_SEC, DEFAULT_CONTINUE_TIMEOUT_SEC, DEFAULT_READ_WAIT_TIMEOUT_SEC,
    computeRemainingTimeoutSec, detectLikelyTruncation, normalizeBool, openConversationUrl,
    parseFileList, resolvePromptText, responseTiming, runAutoContinueLoop, saveOutputText,
} from './ai-chat-utils.js';
import { trackSubmission } from './diagnostics.js';
import { scopedPage } from './page.js';

const review = { name: 'review', type: 'boolean', default: false, help: 'Preview only: no form changes, uploads or messages' };
const conv = { name: 'conv', help: 'Existing conversation URL or ID on this service' };
const out = { name: 'out', help: 'Write full reply as UTF-8 to a new file' };
const timeout = seconds => ({ name: 'timeout', type: 'int', default: seconds, help: 'Time budget in seconds' });
const output = ['status', 'model', 'mode', 'thinking', 'reasoning', 'filesCount', 'responseTimeSec',
    'continueCount', 'needsContinue', 'copyMethod', 'outFile', 'url', 'text'];

function modes(state) {
    const { model, mode, thinking, reasoning, deepThink, search } = state;
    return { model, mode, thinking, reasoning, deepThink, search };
}

function status(state) {
    const { loggedIn, hasComposer, userMessages, assistantMessages, isGenerating, url } = state;
    return { loggedIn, hasComposer, ...modes(state), userMessages, assistantMessages, isGenerating, url };
}

function positiveSeconds(value, fallback) {
    const n = Number(value ?? fallback);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error('Expected a positive integer for --timeout');
    return n;
}

function checkOutput(file, append = false) {
    if (file && !append && fs.existsSync(file)) throw new Error('OUTPUT_CONFLICT: choose a new --out file');
}

function result(extracted, text, file, extra = {}, append = false) {
    if (!text?.trim()) throw new Error('EXTRACTION_ERROR: empty answer');
    const truncation = detectLikelyTruncation(text);
    const needsContinue = Boolean(extracted.hasContinueBtn || truncation.truncated);
    return {
        status: needsContinue ? 'INCOMPLETE' : 'OK',
        ...modes(extracted), copyMethod: extracted.copyMethod, url: extracted.url,
        needsContinue, truncationReason: extracted.hasContinueBtn ? 'continue_button_visible' : truncation.reason,
        length: text.length, outFile: file ? saveOutputText(file, text, append) : '', text, ...extra,
    };
}

export function commandsFor(provider) {
    const { site, api, hosts, state, ensure, busy, comparison } = provider;
    const comparisonArgs = comparison ? [comparison.arg] : [];
    const decisions = context => context ? { comparison: context.mode, decisions: context.decisions } : {};

    async function open(page, id, fresh = false) {
        if (id) {
            if (provider.warmUp) await ensure(page);
            await openConversationUrl(page, id, {
                baseUrl: 'https://' + hosts[0] + '/', allowedHosts: hosts, route: provider.route,
                buildUrl: (raw, base) => base + provider.prefix + raw,
                waitForComposerFn: api.waitForComposer, hasContentExpr: provider.content,
            });
        } else {
            await ensure(page, { forceNew: fresh });
        }
        if (fresh) {
            await api.startNewChat(page);
            const s = await state(page);
            if (s.userMessages || s.assistantMessages || s.promptLen > 0 || s.attachmentsCount || s.chips?.length) {
                throw new Error('New chat verification failed: leftover turns or attachments');
            }
        }
    }

    async function ask(page, args) {
        const startedAt = Date.now();
        const timeoutSec = positiveSeconds(args.timeout, DEFAULT_ASK_TIMEOUT_SEC);
        const maxContinues = Number(args['max-continues'] ?? 3);
        if (!Number.isSafeInteger(maxContinues) || maxContinues < 0) throw new Error('Invalid --max-continues');
        if (args.prompt && args['prompt-file']) throw new Error('Choose a prompt or --prompt-file, not both');
        const prompt = resolvePromptText(args);
        const context = comparison?.context(args, prompt);
        const files = parseFileList(args.files);
        const fresh = normalizeBool(args.new);
        const prepare = normalizeBool(args['prepare-only']);
        if (provider.maxFiles != null && files.length > provider.maxFiles) throw new Error('UPLOAD_ERROR: too many attachments for ' + site);
        if (args.conv && (fresh || files.length || args.model || provider.options?.some(o => args[o.name] != null))) {
            throw new Error('--conv is for a text follow-up; do not combine it with a new chat, files or mode changes');
        }
        checkOutput(args.out);
        if (normalizeBool(args.review)) {
            return { status: 'PREVIEW', site, filesCount: files.length, promptLength: prompt.length,
                model: args.model, ...decisions(context), newChat: fresh, followUp: Boolean(args.conv) };
        }

        await open(page, args.conv, fresh);
        const before = await state(page);
        if (before.isGenerating || (args.conv && !before.assistantMessages)) {
            throw new Error('Conversation is still generating or not loaded');
        }
        if (before.promptLen > 0 || before.attachmentsCount || before.chips?.length) {
            throw new Error('Existing draft or attachments: review the composer before sending.');
        }
        if (comparison && (await busy(page)).hasAbComparison) {
            throw new Error('COMPARISON_REQUIRED: resolve the existing pair in Qwen or use choose before another prompt');
        }
        if (!args.conv) await provider.configure(page, args, before);
        const attached = files.length ? await api.attachFiles(page, files) : { count: 0, attached: [] };
        if (attached.count !== files.length) throw new Error('UPLOAD_ERROR: attachment count mismatch');
        const ready = await state(page);
        const count = ready.attachmentsCount ?? ready.chips?.length;
        if (count != null && count !== files.length) throw new Error('UPLOAD_ERROR: unexpected attachments before sending');
        if (ready.isGenerating || ready.promptLen > 0 || (args.conv && ready.url !== before.url)) {
            throw new Error('Conversation changed before sending');
        }
        const metadata = { filesCount: attached.count, filesAttached: attached.attached };
        if (prepare) {
            await api.fillPrompt(page, prompt);
            return { status: 'PREPARED_NOT_SENT', ...modes(ready), ...metadata, url: ready.url };
        }

        const baseline = await provider.baseline(page);
        const check = await busy(page);
        if (check.hasAbComparison) throw new Error('COMPARISON_REQUIRED: resolve the existing pair in Qwen or use choose before another prompt');
        if (check.isGenerating) throw new Error('Conversation is still generating');
        computeRemainingTimeoutSec(startedAt, timeoutSec, 0, 1);
        const { submittedAtMs } = await api.submitPrompt(page, prompt);
        const wait = await api.waitForResponse(page, baseline, computeRemainingTimeoutSec(startedAt, timeoutSec), context);
        if (wait.pending) return { ...metadata, ...wait.pending, ...responseTiming(submittedAtMs, null) };
        if (wait.timedOut) throw new Error('TIMEOUT: check this chat with ' + site + ' read --conv URL');
        const first = await api.extractLastAssistantResponse(page);
        const run = await runAutoContinueLoop(page, first, {
            startedAt, timeoutSec, maxContinues, autoContinue: normalizeBool(args['auto-continue']),
            completedAtMs: wait.completedAtMs, triggerContinueFn: (tab, seconds) => api.triggerContinue(tab, seconds, context),
            extractFn: api.extractLastAssistantResponse,
        });
        if (run.pending) return { ...metadata, ...run.pending, ...decisions(context),
            ...responseTiming(submittedAtMs, null), continueCount: run.continueCount, partialText: run.fullText };
        const observed = run.extracted;
        return result(observed, run.fullText, args.out, {
            ...metadata, ...decisions(context), mode: observed.mode || ready.mode, continueCount: run.continueCount,
            ...responseTiming(submittedAtMs, run.completedAtMs),
        });
    }

    async function read(page, args) {
        const startedAt = Date.now();
        const seconds = positiveSeconds(args.timeout, DEFAULT_READ_WAIT_TIMEOUT_SEC);
        checkOutput(args.out);
        await open(page, args.conv);
        const current = await busy(page);
        if (current.busy) {
            const baseline = provider.readBaseline ? provider.readBaseline(current)
                : Math.max(0, current.assistantCount - Number(current.userCount <= current.assistantCount));
            const wait = await api.waitForResponse(page, baseline, computeRemainingTimeoutSec(startedAt, seconds, 15));
            if (wait.timedOut) throw new Error('TIMEOUT: conversation is still generating');
        }
        const extracted = await api.extractLastAssistantResponse(page);
        return result(extracted, extracted.text, args.out, responseTiming(null, null));
    }

    async function resume(page, args) {
        const seconds = positiveSeconds(args.timeout, DEFAULT_CONTINUE_TIMEOUT_SEC);
        const context = comparison?.context(args);
        const append = normalizeBool(args.append);
        if (append && !args.out) throw new Error('--append requires --out');
        checkOutput(args.out, append);
        if (normalizeBool(args.review)) return { status: 'PREVIEW', site, action: 'continue', ...decisions(context) };
        await open(page, args.conv);
        const current = await busy(page);
        if (current.hasAbComparison) throw new Error('COMPARISON_REQUIRED: resolve the existing pair in Qwen or use choose before another prompt');
        const draft = await state(page);
        if (draft.promptLen > 0 || draft.attachmentsCount || draft.chips?.length) throw new Error('Existing draft or attachments');
        if (current.isGenerating || !current.assistantCount) throw new Error('No idle assistant turn to continue');
        const previous = append && fs.existsSync(args.out) ? fs.readFileSync(args.out, 'utf8') : '';
        const continuation = await api.triggerContinue(page, seconds, context);
        if (continuation.pending) return continuation.pending;
        if (continuation.timedOut) throw new Error('TIMEOUT: check this chat before continuing again');
        const extracted = await api.extractLastAssistantResponse(page);
        let text = extracted.text;
        if (previous && !text.startsWith(previous)) {
            text = previous.endsWith(text) ? previous : previous + '\n\n' + text;
        }
        return result(extracted, text, args.out, { method: continuation.method, ...decisions(context) }, append);
    }

    function command(name, access, description, args, columns, execute) {
        return {
            site, name, access, description, domain: hosts[0], browser: true,
            siteSession: 'persistent', defaultWindowMode: 'foreground', navigateBefore: false,
            args, columns,
            func: async (raw, kwargs = {}) => {
                const page = scopedPage(raw, hosts);
                const data = await trackSubmission(page, () => execute(page, kwargs));
                return Array.isArray(data) ? data : [data];
            },
        };
    }
    return [
        command('status', 'read', 'Check login indicators and active chat mode', [],
            ['loggedIn', 'hasComposer', 'model', 'mode', 'thinking', 'reasoning', 'url'],
            async page => { await ensure(page); return status(await state(page)); }),
        command('models', 'read', 'List models or supported UI mode aliases', [],
            ['name', 'selected', 'description'], async page => { await ensure(page); return provider.models(page); }),
        command('new', 'write', 'Start and verify a fresh chat', [review], ['status', 'model', 'mode', 'url'],
            async (page, args) => {
                if (normalizeBool(args.review)) return { status: 'PREVIEW', site, action: 'new' };
                await open(page, null, true);
                return { status: 'NEW_CHAT_READY', ...status(await state(page)) };
            }),
        command('ask', 'write', 'Send a prompt and wait for the final answer', [
            { name: 'prompt', positional: true, required: false, help: 'Prompt text instead of --prompt-file' },
            { name: 'prompt-file', help: 'Read the prompt from a UTF-8 file' },
            { name: 'files', help: 'Uploads: JSON path array or quoted semicolon-separated paths' },
            { name: 'model', help: provider.modelHelp }, ...(provider.options ?? []),
            ...comparisonArgs,
            { name: 'new', type: 'boolean', default: false, help: 'Open a fresh chat first' }, conv, review,
            { name: 'prepare-only', type: 'boolean', default: false, help: 'Fill the live composer and UPLOAD files, but do not click Send' },
            timeout(DEFAULT_ASK_TIMEOUT_SEC),
            { name: 'auto-continue', type: 'boolean', default: false, help: 'Allow extra turns for truncated replies' },
            { name: 'max-continues', type: 'int', default: 3, help: 'Maximum extra turns' }, out,
        ], output, ask),
        command('read', 'read', 'Read the last answer without sending a message',
            [conv, timeout(DEFAULT_READ_WAIT_TIMEOUT_SEC), out], output, read),
        command('continue', 'write', 'Use Continue or send a follow-up asking to resume',
            [conv, review, ...comparisonArgs, timeout(DEFAULT_CONTINUE_TIMEOUT_SEC), out,
                { name: 'append', type: 'boolean', default: false, help: 'Merge the continuation into an existing --out file' }],
            output, resume),
        ...(comparison ? [
            command('choose', 'write', 'Inspect or resolve the active Qwen comparison without sending another prompt',
                [review, comparison.arg,
                    { name: 'choice', choices: ['1', '2'], help: 'Answer number from the matching pair' },
                    { name: 'pair', help: 'Pair ID from COMPARISON_PENDING or choose --review' }],
                ['status', 'pair', 'choice', 'question', 'answers'], comparison.choose),
        ] : []),
    ];
}
