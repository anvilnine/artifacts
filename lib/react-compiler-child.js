import { compileReactPage } from './compile-react-page.js';

process.once('disconnect', () => process.exit());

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
  process.send(result);
});
