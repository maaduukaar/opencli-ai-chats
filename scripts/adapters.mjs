#!/usr/bin/env node
// OpenCLI resolves the registry for symlinked sites, including Windows junctions.
// Keep shared modules in the checkout, not in the user's shared helper directory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The host registers the real directory. A Windows 8.3 name in a junction
// target would make its ESM imports appear to come from a different root.
const source = fs.realpathSync.native(fileURLToPath(new URL('../clis/', import.meta.url)));
const sites = ['alice-ai', 'deepseek-ai', 'gigachat', 'kimi-ai', 'qwen-ai'];
const usage = 'node scripts/adapters.mjs link|unlink [--review] [site ...]\nSites: ' + sites.join(', ');

function linkState(dest, target) {
    const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (!stat) return 'absent';
    if (stat.isSymbolicLink()) {
        const existing = path.resolve(path.dirname(dest), fs.readlinkSync(dest));
        if (path.relative(existing, target) === '') return 'linked';
    }
    throw new Error('Refusing to replace or remove an unrelated file, directory or link: ' + dest);
}

function main([action, ...args]) {
    if (action === '--help' || action === '-h') return console.log(usage);
    if (!['link', 'unlink'].includes(action)) throw new Error(usage);
    const review = args.includes('--review');
    const selected = [...new Set(args.filter(arg => arg !== '--review'))];
    const config = process.env.OPENCLI_CONFIG_DIR?.trim() || path.join(os.homedir(), '.opencli');
    const dir = path.resolve(config, 'clis');
    const linking = action === 'link';
    // Check the whole selection before touching the first site, including dangling links.
    const plan = (selected.length ? selected : sites).map(site => {
        if (!sites.includes(site)) throw new Error('Unknown site: ' + site + '\n' + usage);
        const target = path.join(source, site);
        const dest = path.join(dir, site);
        if (linking && !fs.statSync(path.join(target, 'index.js')).isFile()) throw new Error('Missing entry: ' + site);
        const state = linkState(dest, target);
        return { target, dest, state };
    });

    if (linking && !review) fs.mkdirSync(dir, { recursive: true });
    for (const { target, dest, state } of plan) {
        if (state === (linking ? 'linked' : 'absent')) {
            console.log('Already ' + state + ': ' + dest);
            continue;
        }
        if (!review) {
            if (linking) {
                fs.symlinkSync(target, dest, process.platform === 'win32' ? 'junction' : 'dir');
            } else if (linkState(dest, target) === 'linked') {
                fs.unlinkSync(dest); // Never recursively delete a site or follow a junction.
            }
            if (linkState(dest, target) !== (linking ? 'linked' : 'absent')) throw new Error('Verification failed: ' + dest);
        }
        console.log((review ? 'Preview: ' : '') + action + ' ' + dest + ' -> ' + target);
    }
}

try {
    main(process.argv.slice(2));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
