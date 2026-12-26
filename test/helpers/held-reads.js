// Loaded into a test server with --import: a test can hold or fail one read of a stored file.
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';

const readFile = fs.readFile;
const take = (marker) => fs.unlink(marker).then(() => true, () => false);

fs.readFile = async function heldReadFile(file, ...rest) {
  if (await take(`${file}.fail`)) throw new Error('the test failed this read');
  // `<file>.hold` holds the next read of the file until `<file>.go` is there.
  if (await take(`${file}.hold`)) {
    process.stdout.write(`holding ${file}\n`);
    while (!(await take(`${file}.go`))) await wait(10);
  }
  return readFile.call(this, file, ...rest);
};
syncBuiltinESMExports();
