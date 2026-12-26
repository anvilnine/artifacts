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
