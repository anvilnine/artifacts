// Pictures built byte by byte, so that a test says what is in them. The PNG is a real one; the
// others carry what the server reads and a few bytes in place of the pixels.
import zlib from 'node:zlib';

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u16le = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u24le = (n) => { const b = Buffer.alloc(3); b.writeUIntLE(n, 0, 3); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const text = (s) => Buffer.from(s, 'latin1');

// The seconds of the latitude, a number that is nowhere else. Finding these bytes finds the place.
export const PLACE_BYTES = Buffer.concat([u32le(48151623), u32le(1000000)]);
export const COPYRIGHT = 'Drawn by nobody';

// EXIF with a turn, a copyright line and, unless `gps` is false, a place.
export function exif({ gps = true, orientation = 6 } = {}) {
  const entry = (tag, type, count, value) => Buffer.concat([u16le(tag), u16le(type), u32le(count), value]);
  const count = gps ? 3 : 2;
  const after = 8 + 2 + count * 12 + 4;
  const words = text(`${COPYRIGHT}\0`);
  const gpsAt = after + words.length;
  const ifd0 = [
    entry(0x0112, 3, 1, Buffer.concat([u16le(orientation), u16le(0)])),
    entry(0x8298, 2, words.length, u32le(after)),
    ...(gps ? [entry(0x8825, 4, 1, u32le(gpsAt))] : []),
  ];
  const parts = [text('II'), u16le(42), u32le(8), u16le(count), ...ifd0, u32le(0), words];
  if (gps) {
    const latitudeAt = gpsAt + 2 + 2 * 12 + 4;
    parts.push(u16le(2), entry(1, 2, 2, text('N\0\0\0')), entry(2, 5, 3, u32le(latitudeAt)), u32le(0),
      u32le(51), u32le(1), u32le(30), u32le(1), PLACE_BYTES);
  }
  return Buffer.concat(parts);
}

export const XMP_PLACE = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description exif:GPSLatitude="48,15.1623N"/></x:xmpmeta>';

export function pngChunk(type, data) {
  const body = Buffer.concat([text(type), data]);
  return Buffer.concat([u32(data.length), body, u32(zlib.crc32(body))]);
}

// A plain picture of one color, `extra` chunks between the header and the pixels.
export function png({ width = 4, height = 3, extra = [], tail } = {}) {
  const small = width * height <= 4_000_000;
  const rows = small ? Buffer.alloc((width * 3 + 1) * height, 0x90) : Buffer.alloc(16);
  if (small) for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', Buffer.concat([u32(width), u32(height), Buffer.from([8, 2, 0, 0, 0])])),
    ...extra,
    pngChunk('IDAT', zlib.deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
    ...(tail ? [tail] : []),
  ]);
}

export const jpegSegment = (marker, data) => Buffer.concat([Buffer.from([0xff, marker]), u16(data.length + 2), data]);
export const exifSegment = (tiff) => jpegSegment(0xe1, Buffer.concat([text('Exif\0\0'), tiff]));
export const xmpSegment = (xml) => jpegSegment(0xe1, text(`http://ns.adobe.com/xap/1.0/\0${xml}`));

export function jpeg({ width = 4, height = 3, extra = [], tail } = {}) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...extra,
    jpegSegment(0xc0, Buffer.concat([Buffer.from([8]), u16(height), u16(width), Buffer.from([1, 1, 0x11, 0])])),
    jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd9]),
    ...(tail ? [tail] : []),
  ]);
}

export const riff = (fourcc, data) => Buffer.concat([text(fourcc), u32le(data.length), data, Buffer.alloc(data.length % 2)]);
const lossy = (width, height) => riff('VP8 ', Buffer.concat([Buffer.from([0, 0, 0, 0x9d, 0x01, 0x2a]), u16le(width), u16le(height)]));

export function webp({ width = 4, height = 3, canvas = [width, height], extra = [], flags = 0, tail } = {}) {
  const header = riff('VP8X', Buffer.concat([Buffer.from([flags, 0, 0, 0]), u24le(canvas[0] - 1), u24le(canvas[1] - 1)]));
  const body = Buffer.concat([text('WEBP'), header, lossy(width, height), ...extra]);
  return Buffer.concat([text('RIFF'), u32le(body.length), body, ...(tail ? [tail] : [])]);
}

export function gif({ width = 4, height = 3, frame = [width, height], extra = [], tail } = {}) {
  return Buffer.concat([
    text('GIF89a'), u16le(width), u16le(height), Buffer.from([0x80, 0, 0]), Buffer.from([0, 0, 0, 255, 255, 255]),
    ...extra,
    Buffer.from([0x2c]), u16le(0), u16le(0), u16le(frame[0]), u16le(frame[1]), Buffer.from([0]),
    Buffer.from([2, 2, 0x4c, 0x01, 0, 0x3b]),
    ...(tail ? [tail] : []),
  ]);
}
