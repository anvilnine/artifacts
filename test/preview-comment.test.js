// The pull request comment of both workflow templates: the address the server gave, or none at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const templates = ['docs/ci-preview.md', 'examples/playwright-report/.github/workflows/playwright-report.yml'];
const skip = spawnSync('jq', ['--version']).status !== 0 && 'jq is not installed';

for (const file of templates) {
  test(`${file} links to the address of a public file and keeps a private one out`, { skip }, async () => {
    const text = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    const filters = [...text.matchAll(/jq -e?r '("access=[^']*|select\([^']*)'/g)].map((m) => m[1]);
    const script = /script: \|\n((?: {12}[^\n]*\n)*? {12}const marker [^]*?\n) {6}(?:- name|\S)/.exec(text)?.[1]
      ?? /script: \|\n((?: {12}[^\n]*\n)* {12}const [^]*?\n {12}\}\n)/.exec(text.slice(text.indexOf('ACCESS: $')))[1];
    assert.equal(filters.length, 2);

    async function comment(answer, VISIBILITY) {
      const outputs = {};
      for (const filter of filters) {
        const { stdout } = spawnSync('jq', ['-r', filter], { input: JSON.stringify(answer), env: { PATH: process.env.PATH, VISIBILITY }, encoding: 'utf8' });
        for (const line of stdout.split('\n').filter(Boolean)) outputs[line.slice(0, line.indexOf('='))] = line.slice(line.indexOf('=') + 1);
      }
      let sent;
      const github = { paginate: async () => [], rest: { issues: { createComment: async ({ body }) => { sent = body; } } } };
      const env = { ACCESS: outputs.access, URL: outputs.url ?? '', SLUG: 'pr-1', HEAD: '0123456789', VISIBILITY, ARTIFACTS_URL: 'https://dash.test' };
      await new Function('github', 'context', 'process', `return (async () => {${script}})()`)(github, { repo: {}, issue: { number: 1 } }, { env });
      return { sent, passedOn: JSON.stringify(outputs) };
    }

    const url = 'https://files.test/a/pr-1/';
    assert.match((await comment({ visibility: 'public', url }, 'public')).sent, /https:\/\/files\.test\/a\/pr-1\/$/);
    for (const [answer, wanted] of [
      [{ visibility: 'private', url: `${url}?k=secret` }, 'private'],
      [{ visibility: 'private', url: `${url}?k=secret` }, 'public'],
      [{ visibility: 'public', url }, 'private'],
      [{ visibility: 'public', url, disabled: true }, 'public'],
    ]) {
      const { sent, passedOn } = await comment(answer, wanted);
      assert.doesNotMatch(sent, /https?:/, JSON.stringify(answer));
      assert.doesNotMatch(passedOn, /secret/);
    }
  });
}
