import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
function sandbox(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'adapter test '));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const dir = path.join(cwd, 'profile', 'clis');
    const run = (...args) => execFileSync(process.execPath, [path.join(repo, 'scripts/adapters.mjs'), ...args], {
        cwd, env: { ...process.env, OPENCLI_CONFIG_DIR: 'profile' }, encoding: 'utf8', stdio: 'pipe',
    });
    return { dir, run, cwd };
}

test('preview is inert and link/unlink are scoped, repeatable and independent of cwd', t => {
    const { dir, run } = sandbox(t);
    assert.match(run('link', '--review'), /Preview:/);
    assert.equal(fs.existsSync(dir), false);
    run('link', 'gigachat', 'gigachat');
    assert.deepEqual(fs.readdirSync(dir), ['gigachat']);
    assert.match(run('link', 'gigachat'), /Already linked/);
    run('link');
    assert.equal(fs.readdirSync(dir).length, 5);
    assert.equal(fs.realpathSync(path.join(dir, 'gigachat')), fs.realpathSync(path.join(repo, 'clis/gigachat')));
    run('unlink', '--review');
    assert.equal(fs.readdirSync(dir).length, 5);
    run('unlink', 'gigachat');
    assert.match(run('unlink', 'gigachat'), /Already absent/);
    run('unlink');
    assert.ok(fs.existsSync(path.join(repo, 'clis/gigachat/index.js')));
    assert.deepEqual(fs.readdirSync(dir), []);
});

test('a foreign directory, symlink, or missing link target cannot be overwritten or removed', t => {
    const { run, dir, cwd } = sandbox(t);
    const other = path.join(cwd, 'other');
    const dest = path.join(dir, 'qwen-ai');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(other);
    fs.symlinkSync(other, dest, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => run('link'), /Refusing/);
    assert.deepEqual(fs.readdirSync(dir), ['qwen-ai']);
    assert.throws(() => run('unlink'), /Refusing/);
    fs.rmdirSync(other);
    assert.throws(() => run('link'), /Refusing/);
    fs.unlinkSync(dest);
    fs.mkdirSync(dest);
    assert.throws(() => run('unlink'), /Refusing/);
    assert.throws(() => run('link'), /Refusing/);
    assert.throws(() => run('link', 'alice-ai', '../foreign'), /Unknown site/);
    assert.deepEqual(fs.readdirSync(dir), ['qwen-ai']);
});
