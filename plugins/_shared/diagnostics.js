const evidence = new WeakMap();
export function recordSubmit(page, details) {
    // Do not keep DOM snapshots, account names, or message contents.
    evidence.get(page)?.push({ phase: details.phase, submittedAtMs: details.submittedAtMs });
}

export async function trackSubmission(page, operation) {
    const events = [];
    evidence.set(page, events);
    try {
        return await operation();
    } catch (error) {
        const last = events.at(-1)?.phase;
        const cause = failureStatus(error);
        const barrier = ['QUOTA_LIMIT', 'QUEUE_EXCLUDED', 'CAPTCHA_BLOCKED', 'CONSENT_REQUIRED'].includes(cause);
        const status = last === 'clicked' && !barrier ? 'SUBMIT_UNCONFIRMED' : cause;
        const url = await page.evaluate?.('window.location.href').catch(() => '') ?? '';
        const hint = last ? ' Check the conversation before retrying.' : '';
        const chat = /^https:\/\//.test(url) ? ' ' + url.split(/[?#]/)[0] : '';
        throw new Error('[' + status + '] ' + error.message + hint + chat, { cause: error });
    } finally {
        evidence.delete(page);
    }
}

export function failureStatus(error) {
    const msg = [error.message, error.hint].filter(Boolean).join(' ');
    if (/CONSENT_REQUIRED/.test(msg)) return 'CONSENT_REQUIRED';
    const comparison = msg.match(/\bCOMPARISON_(REQUIRED|UNCONFIRMED|CHANGED)\b/);
    if (comparison) return comparison[0];
    if (/CAPTCHA|Access Verification/i.test(msg)) return 'CAPTCHA_BLOCKED';
    if (/приоритетн.{0,8} очеред|priority queue|слишком много людей/i.test(msg)) return 'QUEUE_EXCLUDED';
    if (/бесплатная квота|квота исчерпана|вы достигли лимита|достигнут лимит|лимит обновится|обновите подписку|переключитесь на другую модель|reached (?:the |your )?.*limit|limit will reset|upgrade your (?:plan|subscription)|switch to another model|usage limit|quota/i.test(msg)) return 'QUOTA_LIMIT';
    if (/OUTPUT_CONFLICT/.test(msg)) return 'OUTPUT_CONFLICT';
    if (/MODE_UNVERIFIED/.test(msg)) return 'MODE_UNVERIFIED';
    if (/FOCUS_REQUIRED/.test(msg)) return 'FOCUS_REQUIRED';
    if (/SUBMIT_UNCONFIRMED|send (?:was )?clicked|send button clicked|blocked submission/i.test(msg)) return 'SUBMIT_UNCONFIRMED';
    if (/upload|attach|загруз.{0,12}файл|file limit/i.test(msg)) return 'UPLOAD_ERROR';
    if (/time.?out|timed out/i.test(msg)) return 'TIMEOUT';
    if (/still generating/i.test(msg)) return 'GENERATING';
    if (/EXTRACTION_ERROR|no .*assistant|extract .*response|no final answer/i.test(msg)) return 'EXTRACTION_ERROR';
    if (/not found|selector|verification failed|did not become enabled|composer/i.test(msg)) return 'SELECTOR_ERROR';
    if (/high load|rate limit|перегруж|высокую нагрузку/i.test(msg)) return 'OVERLOAD';
    return 'CONNECTOR_ERROR';
}
