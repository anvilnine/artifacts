import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { parseImageContent, prepareImage, sniffImageType } from '../lib/image.js';
import {
  COPYRIGHT, exif, exifSegment, gif, jpeg, jpegSegment, PLACE_BYTES, png, pngChunk, riff, webp, XMP_PLACE, xmpSegment,
} from './helpers/pictures.js';

const PAGE = Buffer.from('<!doctype html><script>alert(document.domain)</script>');
const says = (bytes) => bytes.toString('latin1');

test('the bytes decide the kind, and what is not one of the four is refused', () => {
  const kinds = [[png(), 'png'], [jpeg(), 'jpg'], [webp(), 'webp'], [gif(), 'gif']];
  for (const [bytes, kind] of kinds) {
    const made = prepareImage(bytes);
    assert.deepEqual([made.kind, made.width, made.height, made.removedLocation], [kind, 4, 3, false]);
    assert.deepEqual(made.bytes, bytes, `a clean ${kind} is stored as it came`);
  }
  const send = (bytes) => () => parseImageContent(Buffer.from(bytes).toString('base64'), 'x.png');
  assert.throws(send('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'), /SVG.*Put it in a page/);
  assert.throws(() => parseImageContent('<?xml version="1.0"?>\n<svg/>'), /Put it in a page/);
  assert.throws(send(PAGE), /not a PNG, JPEG, WebP or GIF/);
  assert.equal(sniffImageType(PAGE), null);
});

test('a picture that is something else too keeps only the picture', () => {
  for (const make of [png, jpeg, webp, gif]) {
    const made = prepareImage(make({ tail: PAGE }));
    assert.deepEqual(made.bytes, make(), `${make.name} drops what follows it`);
  }
  // Inside the picture too: a block nothing draws from is left out.
  assert.ok(!says(prepareImage(png({ extra: [pngChunk('htMl', PAGE)] })).bytes).includes('<script>'));
  assert.ok(!says(prepareImage(jpeg({ extra: [jpegSegment(0xe4, PAGE)] })).bytes).includes('<script>'));
  assert.ok(!says(prepareImage(webp({ extra: [riff('HTML', PAGE)] })).bytes).includes('<script>'));
});

test('no decoder is given more than 100 megapixels, whatever part of the file says so', () => {
  const huge = [
    png({ width: 20000, height: 5001 }),
    jpeg({ width: 20000, height: 5001 }),
    webp({ canvas: [20000, 5001] }),
    webp({ width: 12000, height: 12000, canvas: [4, 3] }),
    gif({ frame: [20000, 5001] }),
  ];
  for (const bytes of huge) assert.throws(() => prepareImage(bytes), /more than 100 megapixels/);
  assert.equal(prepareImage(png({ width: 10000, height: 10000 })).width, 10000);
  // Without a size to read, or without its end, it is not taken.
  assert.throws(() => prepareImage(jpeg().subarray(0, 12)), /cut off or damaged/);
  assert.throws(() => prepareImage(png().subarray(0, 40)), /cut off or damaged/);
});

// The place, the turn and the copyright line, after the picture was prepared.
function after(bytes) {
  const made = prepareImage(bytes);
  assert.ok(!made.bytes.includes(PLACE_BYTES), 'the latitude is gone');
  assert.ok(!says(made.bytes).includes('GPSLatitude'), 'and so is the one in words');
  return made;
}
const turnOf = (bytes) => {
  const at = bytes.indexOf(Buffer.from([0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00]));
  return at < 0 ? null : bytes.readUInt16LE(at + 8);
};

test('where a photo was taken is taken out, and its turn and copyright stay', () => {
  const tiff = exif();
  const webpExif = webp({ flags: 0x0c, extra: [riff('EXIF', tiff), riff('XMP ', Buffer.from(XMP_PLACE))] });
  for (const bytes of [jpeg({ extra: [exifSegment(tiff), xmpSegment(XMP_PLACE)] }), png({ extra: [pngChunk('eXIf', tiff)] }), webpExif]) {
    const made = after(bytes);
    assert.equal(made.removedLocation, true);
    assert.equal(turnOf(made.bytes), 6);
    assert.ok(says(made.bytes).includes(COPYRIGHT));
    // A second pass finds nothing: what was written is a sound picture.
    assert.deepEqual(prepareImage(made.bytes), { ...made, removedLocation: false });
  }
  // The WebP header stops saying there is XMP once there is none.
  assert.equal(prepareImage(webpExif).bytes[20], 0x08);
  const clean = jpeg({ extra: [exifSegment(exif({ gps: false }))] });
  assert.deepEqual(prepareImage(clean), { bytes: clean, kind: 'jpg', width: 4, height: 3, removedLocation: false, turned: true });
});

test('a small file cannot make the server unpack or walk without end', () => {
  const packed = pngChunk('zTXt', Buffer.concat([Buffer.from('Comment\0\0'), zlib.deflateSync(Buffer.alloc(1024 * 1024, 'a'))]));
  const made = prepareImage(png({ extra: Array(9).fill(packed) }));
  assert.equal(made.bytes.length, png().length + 4 * packed.length, 'four megabytes are unpacked, the rest is left out');
  // A list of places with more entries than a camera writes is not walked: the block goes whole.
  const crowded = exif();
  crowded.writeUInt16LE(0xffff, crowded.readUInt32LE(crowded.indexOf(Buffer.from([0x25, 0x88])) + 8));
  assert.ok(!says(prepareImage(jpeg({ extra: [exifSegment(crowded)] })).bytes).includes(COPYRIGHT));
});

test('a place is found where it hides, and EXIF that cannot be read goes whole', () => {
  // Words in a PNG, packed or not, and hex digits as ImageMagick writes them.
  const hex = Buffer.concat([Buffer.from('Exif\0\0'), exif()]).toString('hex');
  const hidden = [
    png({ extra: [pngChunk('iTXt', Buffer.from(`XML:com.adobe.xmp\0\0\0\0\0${XMP_PLACE}`))] }),
    png({ extra: [pngChunk('tEXt', Buffer.from(`Raw profile type exif\0\nexif\n  ${hex.length / 2}\n${hex}\n`))] }),
    // A motion photo keeps a video after the picture, with the place in it.
    jpeg({ tail: Buffer.from('000000000000000c\u00a9xyz+51.5-000.1/', 'latin1') }),
  ];
  for (const bytes of hidden) {
    const made = after(bytes);
    assert.equal(made.removedLocation, true);
    assert.ok(made.bytes.length < bytes.length);
    assert.ok(!says(made.bytes).includes('Raw profile') && !says(made.bytes).includes('\u00a9xyz'));
  }
  // The pointer to the place leads outside the block.
  const broken = exif();
  broken.writeUInt32LE(0xfffff0, broken.indexOf(Buffer.from([0x25, 0x88])) + 8);
  const made = after(jpeg({ extra: [exifSegment(broken)] }));
  assert.equal(turnOf(made.bytes), 6, 'the turn is kept');
  assert.ok(!says(made.bytes).includes(COPYRIGHT), 'the rest of an unreadable block is not');
});
