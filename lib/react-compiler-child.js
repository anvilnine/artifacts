import Module from 'node:module';
import { types } from '@babel/core';
import { parse } from '@babel/parser';
import { compileReactPage } from './compile-react-page.js';

process.once('disconnect', () => process.exit());

// Babel can recurse further after V8 optimizes it. Check the syntax tree
// before the transform so a warm worker cannot accept a page a cold one loses.
function checkDepth(source) {
  let tree;
  try {
    tree = parse(source, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
  } catch (error) {
    if (error instanceof RangeError) throw error;
    return; // Let the compiler report syntax errors with its usual line and message.
  }
  types.traverse(tree, (node, ancestors) => {
    if (ancestors.length > 256) throw new RangeError('React page is nested too deeply');
  });
}

let flushCache = Boolean(process.env.NODE_COMPILE_CACHE);
process.on('message', (source) => {
  let result;
  try {
    checkDepth(source);
    result = compileReactPage(source);
    if (Buffer.byteLength(JSON.stringify(result)) > 24 * 1024 * 1024) {
      result = { tooLarge: true };
    }
  } catch (error) {
    const message = error.message.split('\n')[0].replace(/^.*?artifact\.tsx: /, '').replace(/ \(\d+:\d+\)$/, '');
    result = error instanceof RangeError ? { tooLarge: true } : { error: { message, line: error.loc?.line } };
  }
  // The image build makes the cache read-only as soon as the host exits.
  // Write Babel's compiled modules before the first reply, while the host is waiting.
  if (flushCache) {
    Module.flushCompileCache?.();
    flushCache = false;
  }
  process.send(result);
});
