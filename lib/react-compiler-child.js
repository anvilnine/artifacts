import Module from 'node:module';
import { compileReactPage } from './compile-react-page.js';

process.once('disconnect', () => process.exit());

let flushCache = Boolean(process.env.NODE_COMPILE_CACHE);
process.on('message', (source) => {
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
  // The image build makes the cache read-only as soon as the host exits.
  // Write Babel's compiled modules before the first reply, while the host is waiting.
  if (flushCache) {
    Module.flushCompileCache?.();
    flushCache = false;
  }
  process.send(result);
});
