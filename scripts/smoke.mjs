// Real OpenCLI discovery, isolated from personal adapters. Never starts a browser.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'opencli-plugin.json'), 'utf8'));
const sites = ['alice-ai', 'deepseek-ai', 'gigachat', 'kimi-ai', 'qwen-ai'];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opencli-chats-smoke-'));
const repo = path.join(temp, 'clean checkout');
const env = { ...process.env, CI: '1', npm_config_offline: 'true', npm_config_audit: 'false',
    OPENCLI_CACHE_DIR: path.join(temp, 'cache') };

// An explicit host makes it possible to test multiple releases side-by-side.
function host() {
    if (process.env.OPENCLI_ENTRY) return [process.execPath, path.resolve(process.env.OPENCLI_ENTRY)];
    if (process.platform !== 'win32') return ['opencli'];
    const shim = execFileSync('where.exe', ['opencli.cmd'], { encoding: 'utf8' }).split(/\r?\n/)[0];
    const pkg = path.join(path.dirname(shim), 'node_modules', '@jackwener', 'opencli');
    const bin = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).bin.opencli;
    return [process.execPath, path.resolve(pkg, bin)];
}

const [exe, ...prefix] = host();
function cli(...args) {
    return execFileSync(exe, [...prefix, ...args], { env, encoding: 'utf8', cwd: repo, timeout: 60000 });
}

function manage(...args) {
    execFileSync(process.execPath, ['scripts/adapters.mjs', ...args], { env, cwd: repo, timeout: 10000 });
}

function run(...args) {
    const output = cli(...args);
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
    for (const file of ['index.js', 'package.json', 'package-lock.json', 'opencli-plugin.json', 'clis', 'scripts']) {
        fs.cpSync(path.join(root, file), path.join(repo, file), {
            recursive: true, filter: src => path.basename(src) !== 'node_modules',
        });
    }
    env.OPENCLI_CONFIG_DIR = path.join(temp, 'profile');
    const version = cli('--version').trim();
    console.log('Testing local JS adapters on OpenCLI ' + version);
    manage('link', 'gigachat');
    verify('gigachat');
    manage('link');
    for (const site of sites) verify(site);
    assert.ok(!fs.existsSync(path.join(repo, 'node_modules')));
    manage('unlink');
    assert.deepEqual(fs.readdirSync(path.join(env.OPENCLI_CONFIG_DIR, 'clis')), []);
    assert.ok(fs.existsSync(path.join(repo, 'clis/alice-ai/index.js')));

    if (version.startsWith('2.1.')) {
        // Exercise the legacy local entry points only where the host supports them.
        env.OPENCLI_CONFIG_DIR = path.join(temp, 'legacy-individual');
        for (const site of sites) {
            const result = run('plugin', 'install', path.resolve(repo, manifest.plugins[site].path));
            assert.deepEqual(result.installed, [site]);
        }
        for (const site of sites) verify(site);
        env.OPENCLI_CONFIG_DIR = path.join(temp, 'legacy-bundle');
        const bundle = run('plugin', 'install', repo);
        assert.deepEqual(bundle.installed, [manifest.name]);
        for (const site of sites) verify(site);
    }
} finally {
    // Only our unique temporary tree; rmSync unlinks junctions, not their targets.
    fs.rmSync(temp, { recursive: true, force: true });
}
