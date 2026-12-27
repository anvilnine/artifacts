import Module from 'node:module';
import { types } from '@babel/core';
import { parse } from '@babel/parser';
import { compileReactPage } from './compile-react-page.js';
import { buildTailwindCss, STYLE_LIMITS, stylesheetFits, tailwindCandidates } from './tailwind-css.js';
import { needsBrowserTailwind } from './tailwind-runtime.js';

process.once('disconnect', () => process.exit());

// Babel can recurse further after V8 optimizes it, so a warm worker accepts
// deeper pages than a cold one. Measure the syntax tree, parentheses included,
// so the host can hold new publishes to one depth whatever the worker's history.
const MAX_DEPTH = 256;
function tooDeep(source) {
  let tree;
  try {
    tree = parse(source, { sourceType: 'module', plugins: ['jsx', 'typescript'], createParenthesizedExpressions: true });
  } catch (error) {
    // A syntax error is the compiler's to report, with its usual line and message.
    return error instanceof RangeError;
  }
  return deeper(tree, 0);
}

// Stops one level past the limit, so measuring cannot run out of stack.
function deeper(node, depth) {
  if (depth > MAX_DEPTH) return true;
  for (const key of types.VISITOR_KEYS[node.type] ?? []) {
    for (const child of [node[key]].flat()) {
      if (typeof child?.type === 'string' && deeper(child, depth + 1)) return true;
    }
  }
  return false;
}

// A page's stylesheet is its own job, after the compile: a failure here costs only the stylesheet.
// None for a page that may need classes the source does not spell out.
async function styles(source) {
  try {
    if (needsBrowserTailwind(source)) return {};
    const known = tailwindCandidates(source);
    if (known.length > STYLE_LIMITS.names) return {};
    const css = await buildTailwindCss(known);
    if (!stylesheetFits(css, known)) return {};
    return { tw: { css, known } };
  } catch {
    return {};
  }
}

let flushCache = Boolean(process.env.NODE_COMPILE_CACHE);
process.on('message', async (source) => {
  if (typeof source === 'object') return process.send(await styles(source.tailwind));
  const deep = tooDeep(source);
  let result;
  try {
    result = compileReactPage(source);
    if (Buffer.byteLength(JSON.stringify(result)) > 24 * 1024 * 1024) {
      result = { tooLarge: true };
    }
  } catch (error) {
    const message = error.message.split('\n')[0].replace(/^.*?artifact\.tsx: /, '').replace(/ \(\d+:\d+\)$/, '');
    result = error instanceof RangeError ? { tooLarge: true } : { error: { message, line: error.loc?.line } };
  }
  if (deep) result.deep = true;
  // The image build makes the cache read-only as soon as the host exits.
  // Write Babel's compiled modules before the first reply, while the host is waiting.
  if (flushCache) {
    Module.flushCompileCache?.();
    flushCache = false;
  }
  process.send(result);
});
