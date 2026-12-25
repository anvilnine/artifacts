import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { ERROR_CODES, errorBody } from '../lib/error-codes.js';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const sources = ['server.js', ...readdirSync(new URL('../lib', import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => `lib/${f}`)];

// The arguments of the call that opens at `start`, split at its own commas. Strings and templates are
// skipped whole, so a comma or a bracket in a message does not count.
function callArgs(source, start) {
  const args = [''];
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (c === "'" || c === '"' || c === '`') {
      let end = i + 1;
      while (source[end] !== c) end += source[end] === '\\' ? 2 : 1;
      args[args.length - 1] += source.slice(i, end + 1);
      i = end;
      continue;
    }
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c) && --depth === 0) return args.map((arg) => arg.trim());
    if (c === ',' && depth === 1) args.push('');
    else if (depth > 1 || c !== '(') args[args.length - 1] += c;
  }
  throw new Error('unclosed call');
}

// A client that has to tell two refusals apart gets nothing from a code nobody wrote down, and a 401
// or 409 without one leaves an agent guessing.
test('every refusal in the code uses a code from the list, with a status that code has', () => {
  const problems = [];
  let seen = 0;
  for (const name of sources) {
    const source = read(name);
    const check = (at, status, code) => {
      seen++;
      const where = `${name}:${source.slice(0, at).split('\n').length}`;
      const codes = [...(code || '').matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)].map((m) => m[1]);
      if (['401', '409'].includes(status) && !code) problems.push(`${where} is a ${status} with no code`);
      for (const c of codes) {
        if (!Object.hasOwn(ERROR_CODES, c)) problems.push(`${where} uses ${c}, which is not in lib/error-codes.js`);
        else if (!ERROR_CODES[c].status.includes(Number(status))) problems.push(`${where} sends ${c} with ${status}`);
      }
    };
    for (const m of source.matchAll(/new ApiError(?=\()/g)) {
      const [status, , code] = callArgs(source, m.index + m[0].length);
      check(m.index, status, code);
    }
    for (const m of source.matchAll(/refuse\([^{;]*\{ status: (\d+),([^;]*)\}\);/g)) {
      check(m.index, m[1], /\bcode\b(?:: ('[a-z_]+'))?/.exec(m[2])?.[0]);
    }
    for (const m of source.matchAll(/status\((4\d\d|5\d\d)\)\.json\(\{ error/g)) {
      problems.push(`${name}:${source.slice(0, m.index).split('\n').length} answers without refuse()`);
    }
  }
  assert.ok(seen > 200, `the scan found only ${seen} refusals`);
  const used = sources.map(read).join('\n');
  for (const code of Object.keys(ERROR_CODES)) if (!used.includes(`'${code}'`)) problems.push(`${code} is never sent`);
  assert.deepEqual(problems, []);
});

test('docs/api.md lists every code with its statuses', () => {
  const section = read('docs/api.md').split('\n## Errors\n')[1].split('\n## ')[0];
  const documented = Object.fromEntries([...section.matchAll(/^\| `([a-z_]+)` \| ([\d, ]+) \|/gm)]
    .map(([, code, status]) => [code, status.split(', ').map(Number)]));
  assert.deepEqual(documented, Object.fromEntries(Object.entries(ERROR_CODES).map(([code, { status }]) => [code, status])));
});

test('every docs_url names a heading that exists', () => {
  for (const [code, { status }] of Object.entries(ERROR_CODES)) {
    const url = errorBody({ status: status[0], message: 'x', code }).docs_url;
    if (!url) continue;
    const [page, anchor] = url.split('/docs/')[1].split('#');
    const headings = [...read(`docs/${page}`).matchAll(/^#+ (.+)$/gm)]
      .map((m) => m[1].toLowerCase().replace(/[^a-z0-9 _-]/g, '').replaceAll(' ', '-'));
    if (anchor) assert.ok(headings.includes(anchor), `${code} links to ${page}#${anchor}`);
  }
});
