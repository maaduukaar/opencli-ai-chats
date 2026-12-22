// Real OpenCLI discovery, isolated from personal adapters. Never starts a browser.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'opencli-plugin.json'), 'utf8'));
const sites = Object.keys(manifest.plugins);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opencli-chats-smoke-'));
const repo = path.join(temp, 'clean checkout');
const env = { ...process.env, CI: '1', npm_config_offline: 'true', npm_config_audit: 'false',
    OPENCLI_CACHE_DIR: path.join(temp, 'cache') };

function run(...args) {
    let exe = 'opencli';
    if (process.platform === 'win32') {
        // Resolve npm's installed JS entry point instead of invoking a shell shim.
        const shim = execFileSync('where.exe', ['opencli.cmd'], { encoding: 'utf8' }).split(/\r?\n/)[0];
        const pkg = path.join(path.dirname(shim), 'node_modules', '@jackwener', 'opencli');
        const bin = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).bin.opencli;
        args.unshift(path.resolve(pkg, bin));
        exe = process.execPath;
    }
    const output = execFileSync(exe, args, { env, encoding: 'utf8', cwd: repo, timeout: 60000 });
    const result = JSON.parse(output);
    assert.equal(result.ok, true, output);
    return result.data;
}

function verify(site) {
    const { commands } = run('list', '--site', site, '-f', 'json');
    const names = commands.map(item => item.command).sort();
    const expected = ['ask', 'continue', 'models', 'new', 'read', 'status'];
    if (site === 'qwen-ai') expected.push('choose');
    assert.deepEqual(names, expected.sort().map(n => site + ' ' + n));
    const check = run('adapter', 'check', site);
    assert.equal(check.commands, expected.length);
    assert.equal(check.errors, 0);
    assert.equal(check.warnings, 0);
    console.log(site + ': ' + expected.length + ' commands discovered and validated');
}

try {
    fs.mkdirSync(repo);
    for (const file of ['index.js', 'package.json', 'package-lock.json', 'opencli-plugin.json', 'plugins']) {
        fs.cpSync(path.join(root, file), path.join(repo, file), {
            recursive: true, filter: src => path.basename(src) !== 'node_modules',
        });
    }
    // Test the individual adapters first, so they cannot rely on a root host link.
    env.OPENCLI_CONFIG_DIR = path.join(temp, 'individual');
    for (const site of sites) {
        const result = run('plugin', 'install', path.resolve(repo, manifest.plugins[site].path));
        assert.deepEqual(result.installed, [site]);
    }
    for (const site of sites) verify(site);
    env.OPENCLI_CONFIG_DIR = path.join(temp, 'bundle');
    const bundle = run('plugin', 'install', repo);
    assert.deepEqual(bundle.installed, [manifest.name]);
    for (const site of sites) verify(site);
} finally {
    // Only our unique temporary tree; rmSync unlinks junctions, not their targets.
    fs.rmSync(temp, { recursive: true, force: true });
}
