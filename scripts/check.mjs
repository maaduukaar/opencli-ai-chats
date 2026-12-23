import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);

function* walk(dir) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['.git', 'node_modules', '__pycache__', 'runs', '.venv', '.local', 'results'].includes(item.name)) continue;
        const file = path.join(dir, item.name);
        if (item.isDirectory()) yield* walk(file);
        else if (item.isFile()) yield file;
    }
}

const read = file => fs.readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const pkg = json('package.json');
const manifest = json('opencli-plugin.json');
assert.equal(pkg.version, manifest.version);
assert.equal(pkg.license, 'Apache-2.0');
assert.ok(read('LICENSE').includes('END OF TERMS AND CONDITIONS'));
const sites = fs.readdirSync('clis').filter(s => !s.startsWith('_')).sort();
assert.deepEqual(Object.keys(manifest.plugins).sort(), sites);
assert.equal(sites.length, 5);
for (const site of sites) {
    const entry = manifest.plugins[site];
    assert.equal(entry.version, pkg.version);
    assert.equal(entry.path, 'clis/' + site);
    assert.ok(fs.existsSync(entry.path + '/index.js'));
}

const skills = fs.readdirSync('skills').filter(s => !s.startsWith('.')).sort();
assert.equal(skills.length, 6);
for (const dir of skills) {
    const body = read('skills/' + dir + '/SKILL.md');
    assert.equal(body.match(/^---\r?\nname: ([a-z0-9-]+)\r?\ndescription: [^\n]+/u)?.[1], dir);
}
for (const platform of ['codex', 'claude']) {
    const plugin = json('skills/.' + platform + '-plugin/plugin.json');
    const marketplace = json(platform === 'codex' ? '.agents/plugins/marketplace.json' : '.claude-plugin/marketplace.json');
    assert.equal(marketplace.plugins[0].name, pkg.name);
    assert.equal(plugin.name, pkg.name);
    assert.equal(plugin.version, pkg.version);
    assert.deepEqual(plugin.skills.sort(), skills.map(s => './' + s));
}

for (const file of walk('.')) {
    if (/\.(m?js)$/.test(file)) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    if (file.endsWith('.json') && !file.endsWith('.local.json')) json(file);
    if (file.endsWith('.md') && !file.endsWith('.local.md')) {
        for (const [, link] of read(file).matchAll(/\]\(([^)\s]+)\)/g)) {
            if (/^(?:https?:|#|mailto:)/.test(link)) continue;
            const target = path.resolve(path.dirname(file), link.split('#')[0]);
            assert.ok(fs.existsSync(target), file + ' has a broken relative link: ' + link);
        }
    }
}
console.log('Syntax, local links, five adapter entries, six skills and both marketplaces: OK');
