// Serialized into a browser expression; keep this function self-contained.
// Capture only writes triggered by the site's Copy action, never read clipboard data.
export async function copyButtonText(button) {
    if (!button) return null;
    const clipboard = navigator.clipboard;
    if (!clipboard) return null;
    const saved = new Map();
    let text = null;
    function replace(name, handler) {
        if (typeof clipboard[name] !== 'function') return;
        const previous = Object.getOwnPropertyDescriptor(clipboard, name);
        Object.defineProperty(clipboard, name, { configurable: true, writable: true, value: handler });
        saved.set(name, previous);
    }
    try {
        replace('writeText', async value => { text = String(value ?? ''); });
        replace('write', async items => {
            for (const item of items ?? []) {
                if (item.types?.includes('text/plain')) {
                    const blob = await item.getType('text/plain');
                    text = await blob.text();
                    break;
                }
            }
        });
        if (!saved.size) return null;
        button.click();
        for (let i = 0; i < 10 && text === null; i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        return text;
    } catch {
        return null; // A locked-down clipboard can still use DOM extraction.
    } finally {
        for (const [name, descriptor] of saved) {
            if (descriptor) Object.defineProperty(clipboard, name, descriptor);
            else delete clipboard[name];
        }
    }
}
