import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exif } from './helpers/pictures.js';

const src = readFileSync(new URL('../public/dashboard/publish.js', import.meta.url), 'utf8');
const heicHasPlace = new Function(`${src.match(/^function heicHasPlace\([\s\S]*?^}$/m)[0]}; return heicHasPlace;`)();

// Without it a converted photo would not say that its place was left behind.
test('a HEIC says whether it was taken somewhere', () => {
  const heic = (block) => new Uint8Array(Buffer.concat([Buffer.from('\0\0\0\x18ftypheic'), Buffer.alloc(64), Buffer.from('Exif\0\0'), block, Buffer.alloc(32)]));
  assert.equal(heicHasPlace(heic(exif({ gps: true }))), true);
  assert.equal(heicHasPlace(heic(exif({ gps: false }))), false);
  assert.equal(heicHasPlace(heic(exif({ gps: true }).subarray(0, 12))), false);
});

// A computer greys out a file that the picker does not list, and an iPhone sends the HEIC itself when it is listed.
test('the picker lists HEIC on a computer and not on a phone', () => {
  const base = readFileSync(new URL('../public/dashboard/base.js', import.meta.url), 'utf8');
  const lines = [/^const PICTURE_EXTS = .*$/m, /^const PICTURE_ACCEPT = .*$/m].map((line) => base.match(line)[0]).join('\n');
  const accept = (touch) => new Function('TOUCH', `${lines}; return PICTURE_ACCEPT;`)(touch);
  assert.ok(accept(false).includes('.heic') && accept(false).includes('.heif'));
  assert.ok(!accept(true).some((kind) => kind.includes('hei')));
});
