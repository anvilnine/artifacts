// What a file sent by anybody may cost, and what holds for any bytes. The files are the hand made ones
// of the security review: each is about 7 MB of one thing a walk could trip over.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import zlib from 'node:zlib';

import { IMAGE_MAX_BYTES, prepareImage } from '../lib/image.js';
import { exif, exifSegment, gif, jpeg, jpegSegment, png, pngChunk, riff, webp, XMP_PLACE, xmpSegment } from './helpers/pictures.js';

const ROOM = IMAGE_MAX_BYTES - 400;
const fill = (unit, room = ROOM) => Buffer.alloc(room - (room % unit.length), Buffer.from(unit, 'latin1'));
const cat = (...parts) => Buffer.concat(parts.map((p) => typeof p === 'string' ? Buffer.from(p, 'latin1') : p));
const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

const SOF = jpegSegment(0xc0, Buffer.from('0800100010010111', 'hex'));
const SOS = jpegSegment(0xda, Buffer.from('010100003f00', 'hex'));
const jpg = ({ before = '', scan = '\x01\x02', tail = '' }) => cat('\xff\xd8', before, SOF, SOS, scan, '\xff\xd9', tail);
const pngOf = (middle) => cat(png().subarray(0, 33), middle, png().subarray(33));
const chunk = (type, data = '') => pngChunk(type, Buffer.from(data, 'latin1'));
const webpOf = (chunks) => cat('RIFF', le32(chunks.length + 4), 'WEBP', chunks);
const LOSSLESS = riff('VP8L', Buffer.from('2f0fc003000000', 'hex'));
const gifOf = (blocks) => cat(gif().subarray(0, 19), blocks, gif().subarray(19));
// EXIF of 32 directories that overlap, each as long as it can be and chained to the next.
function directories(size) {
  const tiff = Buffer.alloc(size);
  tiff.write('MM\0*', 'latin1');
  tiff.writeUInt32BE(8, 4);
  const entries = Math.min(65000, Math.floor((size - 452) / 12));
  for (let k = 0; k < 32; k++) {
    tiff.writeUInt16BE(entries, 8 + k * 12);
    if (k < 31) tiff.writeUInt32BE(20 + k * 12, 10 + k * 12 + entries * 12);
  }
  return tiff;
}
const bare = 'MM\0*\0\0\0\x08\0\0\0\0\0\0';

// Refused: more blocks than any picture or animation holds.
const flood = {
  'jpeg restart markers': () => jpg({ before: fill('\xff\xd0') }),
  'jpeg empty segments': () => jpg({ before: fill('\xff\xdb\0\x02') }),
  'jpeg empty comments': () => jpg({ before: fill('\xff\xfe\0\x02') }),
  'jpeg empty content credentials': () => jpg({ before: fill(jpegSegment(0xeb, Buffer.alloc(0)).toString('latin1')) }),
  'jpeg empty XMP parts': () => jpg({ before: fill(jpegSegment(0xe1, cat('http://ns.adobe.com/xap/1.0/\0')).toString('latin1')) }),
  'jpeg many scans': () => cat('\xff\xd8', SOF, fill(SOS.toString('latin1')), '\xff\xd9'),
  'png empty chunks': () => pngOf(fill(chunk('tIME').toString('latin1'))),
  'png unknown chunks': () => pngOf(fill(chunk('abCd').toString('latin1'))),
  'png small eXIf': () => pngOf(fill(chunk('eXIf', bare).toString('latin1'))),
  'webp empty chunks': () => webpOf(cat(LOSSLESS, fill('ALPH\0\0\0\0'))),
  'webp one frame of empty chunks': () => webpOf(riff('ANMF', cat(Buffer.alloc(16), LOSSLESS, fill('ALPH\0\0\0\0', ROOM - 100)))),
  'gif empty comments': () => gifOf(fill('\x21\xfe\0')),
  'gif many frames': () => gifOf(fill('\x2c\0\0\0\0\x10\0\x01\0\0\x02\0')),
};
// Taken or refused, but never for long.
const heavy = {
  'jpeg stuffed scan': () => jpg({ scan: fill('\xff\0') }),
  'jpeg fill bytes in the scan': () => jpg({ scan: cat(Buffer.alloc(ROOM, 0xff), '\0') }),
  'jpeg XMP full of gps': () => jpg({ before: fill(jpegSegment(0xe1, cat('http://ns.adobe.com/xap/1.0/\0', fill('gps', 65000))).toString('latin1')) }),
  'jpeg extended XMP full of gps': () => jpg({ before: fill(jpegSegment(0xe1, cat('http://ns.adobe.com/xmp/extension/\0', Buffer.alloc(40), fill('gps', 65000))).toString('latin1')) }),
  'jpeg EXIF of overlapping directories in each segment': () => jpg({ before: fill(exifSegment(directories(65000)).toString('latin1')) }),
  'jpeg tail of gps': () => jpg({ tail: fill('gps') }),
  'jpeg tail of Exif heads': () => jpg({ tail: fill('Exif\0\0') }),
  'jpeg tail of Exif heads and gps': () => jpg({ tail: cat(fill(`Exif\0\0${bare}`, 8 * 20), fill('gps', ROOM - 200)) }),
  'jpeg tail of Exif heads with big directories': () => jpg({ tail: cat(...Array.from({ length: 8 }, () => cat('Exif\0\0', directories(800000)))) }),
  'png one huge eXIf': () => pngOf(pngChunk('eXIf', directories(ROOM - 100))),
  'png eight large eXIf': () => pngOf(cat(...Array.from({ length: 8 }, () => pngChunk('eXIf', directories(850000))))),
  'png packed text in small pieces': () => pngOf(fill(chunk('zTXt', cat('a\0\0', zlib.deflateSync('x')).toString('latin1')).toString('latin1'))),
  'png raw profile of spaces': () => pngOf(chunk('tEXt', `Raw profile type exif\0${' '.repeat(ROOM - 200)}`)),
  'png raw profile of digits': () => pngOf(chunk('tEXt', `Raw profile type exif\0a ${'1'.repeat(ROOM - 200)}`)),
  'png text of gps': () => pngOf(chunk('tEXt', `a\0${fill('gps', ROOM - 100)}`)),
  'png text of NUL': () => pngOf(chunk('tEXt', `a\0${'\0'.repeat(ROOM - 100)}`)),
  'webp small EXIF': () => webpOf(cat(LOSSLESS, fill(riff('EXIF', cat(bare)).toString('latin1')))),
  'gif blocks of one byte': () => gifOf(cat('\x21\xfe', fill('\x01A'), '\0')),
  'gif comment of gps': () => gifOf(cat('\x21\xfe', fill(`\xff${'gps'.repeat(85)}`), '\0')),
};

test('PNG stops inflating a 256 MiB text chunk before it fills memory', async () => {
  const before = process.resourceUsage().maxRSS;
  const block = Buffer.alloc(1024 * 1024);
  const packed = await buffer(Readable.from(Array(256).fill(block)).pipe(zlib.createDeflate({ level: 1 })));
  const file = pngOf(pngChunk('zTXt', cat('a\0\0', packed)));
  const began = performance.now();
  const made = prepareImage(file);
  const grew = (process.resourceUsage().maxRSS - before) / 1024;
  assert.ok(performance.now() - began < 1500);
  assert.ok(grew < 128, `memory grew by ${Math.round(grew)} MiB`);
  assert.deepEqual(made.bytes, png());
});

test('PNG drops a single text chunk one byte over the 4 MiB unpacking limit', () => {
  const packed = zlib.deflateSync(Buffer.alloc(4 * 1024 * 1024 + 1, 97));
  const file = pngOf(pngChunk('zTXt', cat('a\0\0', packed)));
  assert.deepEqual(prepareImage(file).bytes, png());
});

// The bounds are 300 ms and 150 MB beside the file. The test allows five times that, for a slow runner.
test('no file of 7 MB holds the server for long or takes much memory', () => {
  const before = process.resourceUsage().maxRSS;
  for (const [name, make] of Object.entries({ ...flood, ...heavy })) {
    const file = make();
    assert.ok(file.length <= IMAGE_MAX_BYTES && file.length > ROOM / 2, `${name} is the size it says: ${file.length}`);
    const began = performance.now();
    let refused = false;
    try {
      prepareImage(file);
    } catch (err) {
      assert.equal(err.status, 400, `${name}: ${err.stack}`);
      refused = true;
    }
    const took = performance.now() - began;
    assert.ok(took < 1500, `${name} took ${Math.round(took)} ms`);
    if (name in flood) assert.ok(refused, `${name} is refused`);
  }
  // Kilobytes on every system, as Node gives it. This counts what the test builds too.
  const grew = (process.resourceUsage().maxRSS - before) / 1024;
  assert.ok(grew < 750, `memory grew by ${Math.round(grew)} MB`);
});

// Offsets can point anywhere: a value that claims to sit on the block's own header is not zeroed there.
test('EXIF that would not survive a second walk is not kept', () => {
  const tiff = exif();
  // The latitude's value, sent to the start of the block.
  tiff.writeUInt32LE(0, tiff.indexOf(Buffer.from([2, 0, 5, 0, 3, 0, 0, 0])) + 8);
  const made = prepareImage(jpeg({ extra: [exifSegment(tiff)] }));
  assert.deepEqual(prepareImage(made.bytes), { ...made, removedLocation: false });
});

test('whatever is changed in a file, a second walk gives the same bytes', () => {
  let state = 20261226;
  const random = (n) => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state % n; };
  const tiff = exif();
  const seeds = [
    jpeg({ extra: [exifSegment(tiff), xmpSegment(XMP_PLACE)] }),
    png({ extra: [pngChunk('eXIf', tiff), pngChunk('iTXt', Buffer.from(`XML:com.adobe.xmp\0\0\0\0\0${XMP_PLACE}`))] }),
    webp({ flags: 0x0c, extra: [riff('EXIF', tiff), riff('XMP ', Buffer.from(XMP_PLACE))] }),
    gif({ extra: [Buffer.from('21fe0341424300', 'hex')] }),
  ];
  const odd = [0, 1, 2, 0x7f, 0x80, 0xff, 0xd8, 0xd9, 0xda, 0xe1, 0x3b, 0x21, 0x2c];
  let taken = 0;
  for (let run = 0; run < 6000; run++) {
    let file = Buffer.from(seeds[random(seeds.length)]);
    for (let k = 1 + random(4); k--;) {
      const at = random(file.length);
      const kind = random(5);
      if (kind === 0) file[at] = random(256);
      else if (kind === 1) file[at] = odd[random(odd.length)];
      else if (kind === 2 && at + 4 <= file.length) file.writeUInt32LE([0, 1, 8, 0xffffffff, file.length][random(5)], at);
      else if (kind === 3) file = Buffer.concat([file.subarray(0, at), file.subarray(at, at + random(60)), file.subarray(at)]);
      else if (kind === 4) file = Buffer.concat([file.subarray(0, at), file.subarray(at + random(20))]);
      if (file.length < 12) break;
    }
    let made;
    try {
      made = prepareImage(file);
    } catch (err) {
      assert.equal(err.status, 400, `run ${run}: ${err.stack}`);
      continue;
    }
    taken++;
    const again = prepareImage(made.bytes);
    assert.ok(again.bytes.equals(made.bytes) && !again.removedLocation, `run ${run}: ${file.toString('hex')}`);
  }
  assert.ok(taken > 500, `only ${taken} of the changed files were still pictures`);
});
