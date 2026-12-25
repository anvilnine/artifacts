import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from '@babel/parser';
import { compileReactPage as compile } from '../lib/compile-react-page.js';
import { reactPageImports, scriptJson } from '../lib/react-page.js';

const base = 'https://artifacts.example.com/a/test';
const load = (code) => import(`data:text/javascript,${encodeURIComponent(code)}`);

test('React imports and the JSX transform share one binding', () => {
  for (const [source, expected] of [
    ["import React, { useState as state } from 'react';\nexport default () => <p>{state(0)[0]}</p>", ['React', 'state']],
    ["import * as React from 'react';\nexport default () => <p/>", ['React']],
    ["import { useState } from 'react';\nexport default () => <p>{useState(0)[0]}</p>", ['React', 'useState']],
    ['export default () => <p>{useState(0)[0]}</p>', ['React', 'useState']],
  ]) {
    const { code } = compile(source);
    const names = parse(code, { sourceType: 'module' }).program.body
      .filter((node) => node.type === 'ImportDeclaration' && node.source.value === 'react')
      .flatMap((node) => node.specifiers.map((spec) => spec.local.name)).sort();
    assert.deepEqual(names, expected);
  }
});

test('the module keeps native exports and can find a component without an export', async () => {
  const { code, appExport } = compile(`
    const App = () => 'hello';
    function Child() { return App(); }
    export { Child, Child as default };
  `);
  const page = await load(code);
  assert.equal(page.default(), 'hello');
  assert.equal(page.Child, page.default);
  assert.equal(page[appExport](), 'hello');

  const selfMounted = compile(`
    import { createRoot as mount } from 'react-dom/client';
    mount(document.getElementById('root')).render(null);
  `);
  assert.equal(selfMounted.mountsItself, true);
});

test('TSX strips hook type arguments and keeps runtime enum values', async () => {
  const { code, imports } = compile(`
    import type { Props } from '@/local';
    interface Ref { current: string }
    type State = number;
    const useState = (value: State) => [value] as const;
    const useRef = <T,>(value: T) => ({ current: value });
    enum Message { ready = 'ready' }
    export default function App(_props: Props) {
      const [n] = useState<number>(0);
      const ref = useRef<Ref>({ current: Message.ready });
      return ref.current?.current + n;
    }
  `);
  assert.equal(imports.length, 0);
  assert.equal((await load(code)).default(), 'ready0');
});

// The record keeps the reason, and every list reads every record.
test('a reason that quotes a huge name stays short', () => {
  const { problem } = reactPageImports({ error: { message: `Identifier '${'a'.repeat(1e6)}' has already been declared.`, line: 1 } }, {}, base);
  assert.ok(problem.length > 20 && problem.length <= 300, String(problem.length));
});

test('source and import errors keep their text without creating markup', () => {
  const source = 'throw new Error("</ScRiPt><p>message</p>")';
  const imports = { '</script>': 'https://example.com' };
  const encoded = scriptJson({ source, imports });
  assert.doesNotMatch(encoded, /</);
  assert.deepEqual(JSON.parse(encoded), { source, imports });
});

test('imports resolve from the document and warnings describe the required outside URLs', () => {
  const page = compile(`
    import type { Props } from 'types-only';
    import * as chart from 'recharts';
    export const App = () => chart;
    export const open = () => import('./second.js');
    export const online = () => import('https://cdn.jsdelivr.net/npm/lit@3/index.js');
  `);
  const { map, warnings } = reactPageImports(page, {}, base);
  const relative = page.imports.find(({ name }) => name === './second.js');
  assert.equal(new URL(map.imports[relative.target], base).href, 'https://artifacts.example.com/a/second.js');
  assert.deepEqual(warnings, [
    'This React page loads https://esm.sh/recharts@2.15.0?external=react,react-dom.',
    'This React page loads https://cdn.jsdelivr.net/npm/lit@3/index.js.',
  ]);
});
