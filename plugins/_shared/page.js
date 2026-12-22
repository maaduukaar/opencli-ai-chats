import { assertAllowedUrl, withRetry } from './ai-chat-utils.js';

// Check the origin in the same browser evaluation as the DOM operation. A
// navigation between a URL preflight and an upload must not expose the file.
export function scopedPage(page, hosts) {
    const origins = JSON.stringify(hosts.map(host => 'https://' + host));
    const guarded = js => `(() => {
        if (!${origins}.includes(location.origin) || location.protocol !== 'https:' ||
            location.username || location.password) throw new Error('Unexpected chat origin');
        return (${js});
    })()`;
    return new Proxy(page, {
        get(target, key) {
            if (key === 'goto') return async url => {
                assertAllowedUrl(url, hosts);
                await withRetry(() => target.goto(url), 2, 400);
                assertAllowedUrl(await target.evaluate('window.location.href'), hosts);
            };
            if (key === 'evaluate' || key === 'evaluateOnce') {
                return async js => target[key](js === 'window.location.href' ? js : guarded(js));
            }
            if (key === 'nativeClick') return async (...args) => {
                assertAllowedUrl(await target.evaluate('window.location.href'), hosts);
                return target.nativeClick(...args);
            };
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}
