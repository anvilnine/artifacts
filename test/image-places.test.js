// Every place a location can hide in, from the security review of 2026-12: whether it is taken out,
// and whether the owner is told. They are told whenever one was taken out, and never while one is left.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { prepareImage } from '../lib/image.js';
import { exifSegment, gif, jpeg, jpegSegment, PLACE_BYTES, png, pngChunk, riff, webp } from './helpers/pictures.js';

const NUM = '48.151623';
const TEXT = (s) => Buffer.from(s, 'latin1');
const bytes = (size, write, value, le = true) => { const b = Buffer.alloc(size); b[`${write}${le ? 'LE' : 'BE'}`](value >>> 0); return b; };
const u32 = (n) => bytes(4, 'writeUInt32', n);
const be32 = (n) => bytes(4, 'writeUInt32', n, false);

// EXIF from named directories of [tag, type, count, value]: a number, the name of a directory, or bytes.
function tiff(dirs, le = true) {
  const w16 = (n) => bytes(2, 'writeUInt16', n, le);
  const w32 = (n) => bytes(4, 'writeUInt32', n, le);
  const long = (v) => (Buffer.isBuffer(v) && v.length > 4 ? v.length + (v.length % 2) : 0);
  const at = {};
  let end = 8;
  for (const [name, { entries }] of Object.entries(dirs)) {
    at[name] = end;
    end += 2 + entries.length * 12 + 4 + entries.reduce((sum, e) => sum + long(e[3]), 0);
  }
  const out = [TEXT(le ? 'II' : 'MM'), w16(42), w32(8)];
  for (const [name, { entries, next }] of Object.entries(dirs)) {
    let data = at[name] + 2 + entries.length * 12 + 4;
    const tail = [];
    out.push(w16(entries.length));
    for (const [tag, type, count, v] of entries) {
      let value;
      if (typeof v === 'string') value = w32(at[v]);
      else if (typeof v === 'number') value = type === 3 ? Buffer.concat([w16(v), w16(0)]) : w32(v);
      else if (v.length <= 4) value = Buffer.concat([v, Buffer.alloc(4 - v.length)]);
      else {
        value = w32(data);
        const padded = Buffer.concat([v, Buffer.alloc(v.length % 2)]);
        tail.push(padded);
        data += padded.length;
      }
      out.push(w16(tag), w16(type), w32(count), value);
    }
    out.push(w32(next ? at[next] : 0), ...tail);
  }
  return Buffer.concat(out);
}

const lat = Buffer.concat([u32(48), u32(1), u32(9), u32(1), PLACE_BYTES]);
const GPS = { entries: [[1, 2, 2, TEXT('N\0')], [2, 5, 3, lat], [3, 2, 2, TEXT('E\0')], [4, 5, 3, lat]] };
const TURN = [0x112, 3, 1, 6];
const plain = tiff({ a: { entries: [TURN, [0x8825, 4, 1, 'g']] }, g: GPS });
const inExif = (entries) => tiff({ a: { entries: [TURN, [0x8769, 4, 1, 'e']] }, e: { entries } });
const photo = jpeg({ extra: [exifSegment(plain)] });
const J = (...extra) => jpeg({ extra });
const P = (...extra) => png({ extra });

const attributes = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description exif:GPSLatitude="${NUM}N"/></x:xmpmeta>`;
const xmp = (inner) => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description>${inner}</rdf:Description></x:xmpmeta>`;
const app1 = (xml) => jpegSegment(0xe1, Buffer.concat([TEXT('http://ns.adobe.com/xap/1.0/\0'), Buffer.from(xml)]));
const wide = (s, big) => { const b = Buffer.from(s, 'utf16le'); return big ? b.swap16() : b; };
const extended = (xml, cut) => {
  const whole = TEXT(xml);
  let at = 0;
  return [whole.subarray(0, cut), whole.subarray(cut)].map((part) => {
    const segment = jpegSegment(0xe1, Buffer.concat([TEXT(`http://ns.adobe.com/xmp/extension/\0${'0'.repeat(32)}`), be32(whole.length), be32(at), part]));
    at += part.length;
    return segment;
  });
};
const irb = (id, data) => Buffer.concat([TEXT('8BIM'), Buffer.from([id >> 8, id & 255, 0, 0]), be32(data.length), data, Buffer.alloc(data.length % 2)]);
const app13 = (...parts) => jpegSegment(0xed, Buffer.concat([TEXT('Photoshop 3.0\0'), ...parts]));
const iptc = (n, s) => Buffer.concat([Buffer.from([0x1c, 2, n, 0, s.length]), TEXT(s)]);
const itxt = (keyword, s, packed) => pngChunk('iTXt', Buffer.concat([TEXT(keyword), Buffer.from([0, packed ? 1 : 0, 0, 0, 0]), packed ? zlib.deflateSync(s) : TEXT(s)]));
const tEXt = (s) => pngChunk('tEXt', TEXT(s));
const zTXt = (keyword, value) => pngChunk('zTXt', Buffer.concat([TEXT(`${keyword}\0\0`), zlib.deflateSync(value)]));
// As ImageMagick writes a profile out: a line with its kind, one with its length, then hex digits.
const hex = (kind, data) => `\n${kind}\n${String(data.length).padStart(8)}\n${data.toString('hex').replace(/(.{72})/g, '$1\n')}\n`;
const profile = (kind, data) => zTXt(`Raw profile type ${kind}`, TEXT(hex(kind, data)));
const comment = (s) => {
  const data = TEXT(s);
  const parts = [Buffer.from([0x21, 0xfe])];
  for (let i = 0; i < data.length; i += 255) parts.push(Buffer.from([Math.min(255, data.length - i)]), data.subarray(i, i + 255));
  return Buffer.concat([...parts, Buffer.from([0])]);
};
const exifWithHead = Buffer.concat([TEXT('Exif\0\0'), plain]);
const thumbnail = () => {
  const make = (at) => tiff({ a: { entries: [TURN], next: 'b' }, b: { entries: [[0x201, 4, 1, at], [0x202, 4, 1, photo.length]] } });
  return Buffer.concat([make(make(0).length), photo]);
};

const damaged = (() => {
  const inner = Buffer.from(plain);
  inner.writeUInt16LE(99, inner.indexOf(Buffer.from([1, 0, 2, 0, 2, 0, 0, 0])) + 2); // a type that does not exist
  return jpeg({ extra: [exifSegment(inner)] });
})();

// Still there, also packed or as hex digits?
function left(picture) {
  const looks = [picture, TEXT(picture.toString('latin1').replace(/\0/g, ''))];
  for (let i = picture.indexOf('zTXt'); i >= 0; i = picture.indexOf('zTXt', i + 4)) {
    const data = picture.subarray(i + 4, i + 4 + picture.readUInt32BE(i - 4));
    try { looks.push(zlib.inflateSync(data.subarray(data.indexOf(0) + 2))); } catch {}
  }
  for (const look of [...looks]) {
    const digits = /\n {0,8}\d+\n([0-9a-f\n]+)/.exec(look.toString('latin1'))?.[1];
    if (digits) looks.push(Buffer.from(digits.replace(/\n/g, ''), 'hex'));
  }
  return looks.some((look) => look.includes(PLACE_BYTES) || [NUM, 'Atlantis'].some((word) => look.includes(word)));
}

const TOLD = ['removed', 'told'];
const QUIET = ['removed', 'not told'];
const KEPT = ['kept', 'not told'];
const rows = {
  'EXIF GPS, little endian': [J(exifSegment(plain)), TOLD],
  'EXIF GPS, big endian': [J(exifSegment(tiff({ a: { entries: [TURN, [0x8825, 4, 1, 'g']] }, g: GPS }, false))), TOLD],
  'EXIF GPS in the Exif directory': [J(exifSegment(tiff({ a: { entries: [TURN, [0x8769, 4, 1, 'e']] }, e: { entries: [[0x8825, 4, 1, 'g']] }, g: GPS }))), TOLD],
  'EXIF GPS in the second directory': [J(exifSegment(tiff({ a: { entries: [TURN], next: 'b' }, b: { entries: [[0x8825, 4, 1, 'g']] }, g: GPS }))), TOLD],
  'EXIF GPS in a second segment': [J(exifSegment(tiff({ a: { entries: [TURN] } })), exifSegment(plain)), TOLD],
  'EXIF with one broken GPS value': [J(exifSegment(tiff({ a: { entries: [TURN, [0x8825, 4, 1, 'g']] }, g: { entries: [...GPS.entries, [7, 5, 0xffff, lat]] } }))), TOLD],
  'EXIF cut off after the GPS': [J(exifSegment(tiff({ a: { entries: [TURN, [0x8825, 4, 1, 'g'], [0x8769, 4, 1, 0xfffff0]] }, g: GPS }))), TOLD],
  'thumbnail with GPS of its own': [J(exifSegment(thumbnail())), TOLD],
  'maker note with a preview that has GPS': [J(exifSegment(inExif([[0x927c, 7, photo.length + 6, Buffer.concat([TEXT('Maker\0'), photo])]]))), TOLD],
  'maker note with a GPS directory': [J(exifSegment(inExif([[0x927c, 7, plain.length + 8, Buffer.concat([TEXT('Maker\0\0\0'), plain])]]))), TOLD],
  'maker note that says GPSLatitude': [J(exifSegment(inExif([[0x927c, 7, 30, TEXT(`GPSLatitude=${NUM};`.padEnd(30))]]))), TOLD],
  'maker note with a city': [J(exifSegment(inExif([[0x927c, 7, 30, TEXT('Maker\0City=Atlantis'.padEnd(30))]]))), QUIET],
  'user comment, GPSLatitude in UTF-16': [J(exifSegment(inExif([[0x9286, 7, 52, Buffer.concat([TEXT('UNICODE\0'), wide(`GPSLatitude=${NUM}`.padEnd(22))])]]))), TOLD],
  'user comment with Lat and Lon': [J(exifSegment(inExif([[0x9286, 7, 48, TEXT(`ASCII\0\0\0Lat: ${NUM}, Lon: 11.223344`.padEnd(48))]]))), TOLD],
  'XMP attribute': [J(app1(attributes)), TOLD],
  'XMP element': [J(app1(xmp(`<exif:GPSLatitude>${NUM}</exif:GPSLatitude>`))), TOLD],
  'XMP in UTF-16, little endian': [J(app1(wide(attributes))), TOLD],
  'XMP in UTF-16, big endian': [J(app1(wide(attributes, true))), TOLD],
  'XMP of drones, GpsLatitude': [J(app1(xmp(`<a drone-dji:GpsLatitude="+${NUM}"/>`))), TOLD],
  'XMP of older drones, Latitude': [J(app1(xmp(`<a drone-dji:Latitude="+${NUM}"/>`))), TOLD],
  'XMP geo:lat and geo:long': [J(app1(xmp(`<geo:lat>${NUM}</geo:lat><geo:long>11.223344</geo:long>`))), TOLD],
  'XMP city in words': [J(app1(xmp('<photoshop:City>Atlantis</photoshop:City>'))), KEPT],
  'extended XMP, a word cut over two parts': [J(app1(xmp('<xmpNote:HasExtendedXMP>0</xmpNote:HasExtendedXMP>')), ...extended(attributes, attributes.indexOf('GPSLatitude') + 2)), TOLD],
  'extended XMP, parts in the wrong order': [J(...extended(attributes, attributes.indexOf('GPSLatitude') + 2).reverse()), TOLD],
  'IPTC city': [J(app13(irb(0x0404, iptc(90, 'Atlantis')))), KEPT],
  'Photoshop EXIF 0x0422': [J(app13(irb(0x0422, plain))), TOLD],
  'Photoshop EXIF 0x0423': [J(app13(irb(0x0423, plain))), TOLD],
  'Photoshop XMP 0x0424': [J(app13(irb(0x0424, TEXT(attributes)))), TOLD],
  'Photoshop EXIF over two segments': [J(app13(irb(0x0422, plain).subarray(0, 40)), app13(irb(0x0422, plain).subarray(40))), TOLD],
  'JPEG comment, GPSLatitude': [J(jpegSegment(0xfe, TEXT(`GPSLatitude ${NUM}`))), TOLD],
  'JPEG comment, lat= and lon=': [J(jpegSegment(0xfe, TEXT(`lat=${NUM} lon=11.223344`))), TOLD],
  'unknown APP segment with GPS': [J(jpegSegment(0xe4, plain)), TOLD],
  'second picture with GPS after the first': [jpeg({ extra: [jpegSegment(0xe2, TEXT('MPF\0'))], tail: photo }), TOLD],
  'motion photo, \u00a9xyz': [jpeg({ tail: TEXT(`....\u00a9xyz+${NUM}+011.223344/`) }), TOLD],
  'motion photo, ISO6709': [jpeg({ tail: TEXT(`....com.apple.quicktime.location.ISO6709....+${NUM}+011.223344/`) }), TOLD],
  'PNG eXIf': [P(pngChunk('eXIf', plain)), TOLD],
  'PNG eXIf with the JPEG head': [P(pngChunk('eXIf', exifWithHead)), TOLD],
  'PNG eXIf after the pixels': [Buffer.concat([png().subarray(0, -12), pngChunk('eXIf', plain), png().subarray(-12)]), TOLD],
  'PNG zxIf, packed EXIF of an old draft': [P(pngChunk('zxIf', zlib.deflateSync(plain))), TOLD],
  'PNG iTXt XMP': [P(itxt('XML:com.adobe.xmp', attributes)), TOLD],
  'PNG iTXt XMP, packed': [P(itxt('XML:com.adobe.xmp', attributes, true)), TOLD],
  'PNG tEXt named exif:GPSLatitude': [P(tEXt(`exif:GPSLatitude\0${NUM}`)), TOLD],
  'PNG zTXt named GPSLatitude': [P(zTXt('GPSLatitude', NUM)), TOLD],
  'PNG tEXt that says GPSLatitude': [P(tEXt(`Comment\0GPSLatitude ${NUM}`)), TOLD],
  'PNG tEXt named Location, bare numbers': [P(tEXt(`Location\0${NUM}, 11.223344`)), TOLD],
  'PNG raw profile exif': [P(profile('exif', exifWithHead)), TOLD],
  'PNG raw profile APP1': [P(tEXt(`Raw profile type APP1\0${hex('APP1', exifWithHead)}`)), TOLD],
  'PNG raw profile xmp': [P(profile('xmp', TEXT(attributes))), TOLD],
  'PNG raw profile 8bim with EXIF': [P(profile('8bim', irb(0x0422, plain))), TOLD],
  'PNG raw profile 8bim with XMP': [P(profile('8bim', irb(0x0424, TEXT(attributes)))), TOLD],
  'PNG raw profile iptc, a city': [P(profile('iptc', irb(0x0404, iptc(90, 'Atlantis')))), KEPT],
  'PNG packed text over the allowance': [P(zTXt('Comment', Buffer.alloc(5e6, 97)), zTXt('GPSLatitude', NUM)), TOLD],
  'WebP EXIF': [webp({ flags: 8, extra: [riff('EXIF', plain)] }), TOLD],
  'WebP EXIF with the JPEG head': [webp({ flags: 8, extra: [riff('EXIF', exifWithHead)] }), TOLD],
  'WebP XMP': [webp({ flags: 4, extra: [riff('XMP ', TEXT(attributes))] }), TOLD],
  'WebP EXIF inside a frame': [webp({ extra: [riff('ANMF', Buffer.concat([Buffer.alloc(16), webp().subarray(30), riff('EXIF', plain)]))] }), TOLD],
  'WebP EXIF after the end': [webp({ tail: riff('EXIF', plain) }), TOLD],
  'GIF XMP': [gif({ extra: [Buffer.concat([Buffer.from([0x21, 0xff, 11]), TEXT('XMP DataXMP'), TEXT(attributes), Buffer.from([1, ...Array.from({ length: 256 }, (_, i) => 255 - i), 0])])] }), TOLD],
  'GIF comment': [gif({ extra: [comment(`GPSLatitude ${NUM}`)] }), TOLD],
  'GIF comment with a word cut at 255 bytes': [gif({ extra: [comment(`${'.'.repeat(250)}GPSLatitude="${NUM}"`)] }), TOLD],
  // Nothing was taken out, and the colors of a picture are not to be changed.
  'colour profile with GPS words': [J(jpegSegment(0xe2, TEXT(`ICC_PROFILE\0\x01\x01GPSLatitude ${NUM}`))), KEPT],
  // Ways of writing a place that apps and people use.
  'JPEG comment, GPS: and numbers': [J(jpegSegment(0xfe, TEXT(`GPS: ${NUM}, 11.223344`))), TOLD],
  'JPEG comment, Lat: N': [J(jpegSegment(0xfe, TEXT(`Lat: N ${NUM}`))), TOLD],
  'XMP georss:point': [J(app1(xmp(`<georss:point>${NUM} 11.223344</georss:point>`))), TOLD],
  'IPTC caption with a latitude': [J(app13(irb(0x0404, iptc(120, `Latitude: ${NUM}`)))), TOLD],
  'Photoshop EXIF after 256 other blocks': [J(app13(...Array(256).fill(irb(0x0bb7, Buffer.alloc(0))), irb(0x0422, plain))), TOLD],
  'a photo with GPS, as base64 in XMP': [J(app1(xmp(`<a GImage:Data="${photo.toString('base64')}"/>`))), TOLD],
  // A picture inside an EXIF field whose own EXIF is damaged before its latitude.
  'a damaged EXIF block inside another': [J(exifSegment(inExif([[0xc6d2, 7, damaged.length, damaged]]))), TOLD],
  'the same behind four empty Exif heads': [J(exifSegment(inExif([[0xc6d2, 7, damaged.length + 24, Buffer.concat([TEXT('Exif\0\0'.repeat(4)), damaged])]]))), TOLD],
  // The town in the caption stays, and the owner hears that too: see below.
  'GPS taken out, a town left in a caption': [J(exifSegment(plain), app13(irb(0x0404, iptc(90, 'Atlantis')))), ['kept', 'told']],
};

test('a place is taken out wherever it hides, and the owner hears of it', () => {
  const got = {};
  const wanted = {};
  for (const [name, [picture, expected]] of Object.entries(rows)) {
    const made = prepareImage(picture);
    got[name] = [left(made.bytes) ? 'kept' : 'removed', made.removedLocation ? 'told' : 'not told'];
    wanted[name] = expected;
    assert.deepEqual(prepareImage(made.bytes).bytes, made.bytes, `${name}: a second walk gives the same bytes`);
  }
  assert.deepEqual(got, wanted);
});

test('a town that stays in a caption is said with the place that went, and alone it is not', () => {
  const town = xmp('<photoshop:City>Atlantis</photoshop:City>');
  const stays = (...parts) => {
    const made = prepareImage(J(...parts));
    return [made.removedLocation, Boolean(made.townStays)];
  };
  assert.deepEqual(stays(exifSegment(plain), app1(town)), [true, true]);
  assert.deepEqual(stays(exifSegment(plain), app13(irb(0x0404, iptc(101, 'Nowhere')))), [true, true]);
  assert.deepEqual(stays(app1(town)), [false, false]);
  // A field with nothing in it names no town.
  assert.deepEqual(stays(exifSegment(plain), app1(xmp('<photoshop:City></photoshop:City><photoshop:Country/>'))), [true, false]);
});

test('what a person wrote stays theirs, and the note does not claim more than was done', () => {
  const said = (...parts) => {
    const made = prepareImage(J(...parts));
    return [made.removedLocation, Boolean(made.placeMayStay)];
  };
  const comment = (words) => jpegSegment(0xfe, TEXT(words));
  assert.deepEqual(said(exifSegment(plain), comment(`${NUM}, 11.223344`)), [true, true]);
  assert.deepEqual(said(exifSegment(plain), app1(xmp(`<dc:description><rdf:Alt><rdf:li>${NUM} 11.223344</rdf:li></rdf:Alt></dc:description>`))), [true, true]);
  assert.deepEqual(said(exifSegment(plain), app1(xmp('<exif:FNumber>1.6959938131</exif:FNumber>'))), [true, false]);
  assert.deepEqual(said(comment(`${NUM}, 11.223344`)), [false, false]);
});

test('nothing is said about a place that never was', () => {
  const told = (part) => prepareImage(J(part)).removedLocation;
  assert.equal(told(jpegSegment(0xfe, TEXT('platitude 3'))), false);
  assert.equal(told(jpegSegment(0xfe, TEXT('Exposure latitude: 3 stops'))), false);
  // A depth map in XMP: letters enough to spell a GPS field by chance.
  assert.equal(told(app1(xmp(`<a GDepth:Data="${'qX4gpsBzAlt+'.repeat(400)}"/>`))), false);
  // A maker note that holds something like the start of a block of its own.
  assert.equal(told(exifSegment(inExif([[0x927c, 7, 60, Buffer.concat([TEXT('Nikon\0\x02\x10\0\0MM\0*\0\0\0\x08'), Buffer.alloc(42, 0xee)])]]))), false);
});
