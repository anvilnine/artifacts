import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// A top-level module that nobody adds to `files` works in a checkout and breaks every installed CLI.
test('package.json ships every top-level file the CLI and the server import', () => {
  const { files } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const source = readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
    for (const [, path] of source.matchAll(/(?:from|import)\s*\(?\s*['"]\.\/([^'"]+)['"]/g)) {
      const [top, ...rest] = path.split('/');
      assert.ok(files.includes(rest.length ? `${top}/` : top), `${name} imports ./${path}, which "files" leaves out`);
      if (!rest.length) visit(top);
    }
  };
  visit('cli.js');
  visit('server.js');
  assert.ok(seen.has('ratelimit.js'));
});

// connect installs this file for the agent, and without it an installed command only says so in passing.
test('the package holds the publishing skill, and no other hidden file', () => {
  const [{ files }] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  assert.deepEqual(files.map((f) => f.path).filter((name) => /(^|\/)\./.test(name)), ['.agents/skills/dropkiln-publish/SKILL.md']);
});
