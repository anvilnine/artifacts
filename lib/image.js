// Pictures: PNG, JPEG, WebP and GIF, published as type `image`.
//
// The bytes decide the kind, never a name or a header. Every picture is walked block by block before
// it is stored, for three reasons: its width and height have to be known so that no browser is given
// more than IMAGE_MAX_PIXELS to decode, whatever follows the picture is cut off, and the place a
// photo was taken is taken out. Nothing is decoded or encoded again, so the picture stays as it was.
//
// What is stored is only what the walk kept. A block this file does not know is left out, so that no
// location goes along inside something nobody looked at.

import zlib from 'node:zlib';
import { ApiError } from './errors.js';
import { crc32 } from './qr.js';

export const IMAGE_MAX_BYTES = 7 * 1024 * 1024; // as base64 in a JSON body, like a PDF, see lib/pdf.js
export const IMAGE_MAX_PIXELS = 100_000_000;
export const LOCATION_NOTE = 'We removed where this photo was taken.';
export const altStayedNote = (alt) => `The description of the picture stayed: “${alt}”.`;
export const ALT_MAX = 300;

// The extension each kind is downloaded and archived with.
const KINDS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
export const IMAGE_EXTENSIONS = Object.values(KINDS);
export const imageMime = (kind) => Object.keys(KINDS).find((mime) => KINDS[mime] === kind) || null;

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

// The type the first bytes start as, however few there are.
export function magicImageType(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  if (buf.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (['GIF87a', 'GIF89a'].includes(buf.toString('latin1', 0, 6))) return 'image/gif';
  return null;
}

// The image type the bytes say they are, or null. A Content-Type header is only a claim.
export const sniffImageType = (buf) => (buf?.length >= 12 ? magicImageType(buf) : null);

export const imageKind = (buf) => KINDS[sniffImageType(buf)] || null;

// The kind a stored record names, for a file name. A record edited by hand can say anything.
export const recordedKind = (meta) => (IMAGE_EXTENSIONS.includes(meta?.image?.kind) ? meta.image.kind : null);

// The words under "What does the picture show?", as one line.
export function parseAlt(value) {
  if (typeof value !== 'string') throw new ApiError(400, 'alt must be a string');
  const alt = value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if ([...alt].length > ALT_MAX) throw new ApiError(400, `alt can have up to ${ALT_MAX} characters`);
  return alt;
}

// The bytes of a picture sent as base64 in `content`.
export function parseImageContent(value, name = 'This picture') {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, 'content (base64-encoded picture bytes) is required for an image artifact');
  }
  // `base64 photo.jpg` wraps its lines, and a browser's FileReader leaves a data: prefix.
  const encoded = value.trim().replace(/^data:[^,]{0,100};base64,/i, '').replace(/\s+/g, '');
  const buf = Buffer.from(encoded, 'base64');
  if (sniffImageType(buf)) return buf;
  // Text sent as it is, or text in base64.
  const start = `${value.slice(0, 2048)}\n${buf.toString('utf8', 0, 2048)}`;
  if (/<svg[\s>/]/i.test(start)) {
    throw new ApiError(400, `${name} is an SVG. It can carry scripts, so it is not taken as a picture. Put it in a page.`);
  }
  if (buf.toString('latin1', 4, 8) === 'ftyp' && /^(heic|heix|hevc|mif1|msf1|avif)/.test(buf.toString('latin1', 8, 12))) {
    throw new ApiError(400, `${name} is a HEIC or AVIF photo. Save it as a JPEG, then publish that copy.`);
  }
  throw new ApiError(400, `${name} is not a PNG, JPEG, WebP or GIF picture.`);
}

class Damaged extends Error {}
const need = (ok) => { if (!ok) throw new Damaged(); };

// A location as XMP and other text writes it: exif:GPSLatitude, drone-dji:GpsLongtitude and so on.
// NUL bytes are dropped first, which also reads UTF-16 and UTF-32.
const PLACE = /gps[\w.:-]{0,16}?(lat|lon|lng|pos|coord|area|alt)/i;
const namesPlace = (bytes) => PLACE.test(bytes.toString('latin1').replace(/\0/g, ''));

// ---------------------------------------------------------------------------
// EXIF
// ---------------------------------------------------------------------------

const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const TAG = { thumbnail: 0x201, thumbnailLength: 0x202, orientation: 0x112, subIfds: 0x14a, xmp: 0x2bc, exifIfd: 0x8769, gps: 0x8825, interop: 0xa005 };
// Latitude, longitude, where it was heading, and a place in words.
const GPS_PLACE_TAGS = [2, 4, 20, 22, 28];

function tiffReader(tiff) {
  const order = tiff.toString('latin1', 0, 2);
  need(tiff.length >= 8 && (order === 'II' || order === 'MM'));
  const le = order === 'II';
  const u16 = (at) => { need(at >= 0 && at + 2 <= tiff.length); return le ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at); };
  const u32 = (at) => { need(at >= 0 && at + 4 <= tiff.length); return le ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at); };
  const set16 = (at, v) => (le ? tiff.writeUInt16LE(v, at) : tiff.writeUInt16BE(v, at));
  const set32 = (at, v) => (le ? tiff.writeUInt32LE(v, at) : tiff.writeUInt32BE(v, at));
  need(u16(2) === 42);
  const count = (ifd) => { const n = u16(ifd); need(ifd + 2 + n * 12 <= tiff.length); return n; };
  const entry = (ifd, i) => {
    const at = ifd + 2 + i * 12;
    const type = u16(at + 2);
    const size = (TYPE_SIZE[type] || 0) * u32(at + 4);
    return { at, tag: u16(at), type, n: u32(at + 4), size, data: size > 4 ? u32(at + 8) : at + 8 };
  };
  const value = (e) => (e.type === 3 ? u16(e.at + 8) : u32(e.at + 8));
  const next = (ifd, n) => (ifd + 6 + n * 12 <= tiff.length ? u32(ifd + 2 + n * 12) : 0);
  return { u16, u32, set16, set32, count, entry, value, next };
}

// The number a camera writes for how to turn the picture, or 1. Read on its own, so that it can be
// kept when the rest of the EXIF has to go.
function orientationOf(tiff) {
  try {
    const r = tiffReader(tiff);
    const ifd = r.u32(4);
    for (let i = 0, n = r.count(ifd); i < n; i++) {
      const e = r.entry(ifd, i);
      if (e.tag === TAG.orientation) { const v = r.value(e); return v >= 1 && v <= 8 ? v : 1; }
    }
  } catch (err) {
    if (!(err instanceof Damaged)) throw err;
  }
  return 1;
}

// EXIF that says how to turn the picture and nothing else.
function onlyOrientation(orientation) {
  if (orientation === 1) return null;
  const tiff = Buffer.from('49492a0008000000010012010300010000000000000000000000', 'hex');
  tiff.writeUInt16LE(orientation, 18);
  return tiff;
}

// Takes the location out of a copy of an EXIF block, in place: the GPS values are zeroed and the
// entry that points to them is removed. Nothing else moves, so every other offset stays right.
function takeOutPlace(tiff) {
  const r = tiffReader(tiff);
  const zero = (at, size) => { need(at >= 0 && at + size <= tiff.length); tiff.fill(0, at, at + size); };
  // A camera writes one of each. A block that asks for many is not read at all, so that a small file
  // cannot keep the server busy.
  let found = false, moved = 0, looked = 0;

  function dropEntry(ifd, i) {
    need(++moved <= 8);
    const n = r.count(ifd);
    const after = r.next(ifd, n);
    const at = ifd + 2 + i * 12;
    const end = ifd + 2 + n * 12;
    tiff.copyWithin(at, at + 12, end);
    r.set16(ifd, n - 1);
    const hasNext = end + 4 <= tiff.length;
    zero(end - 12, hasNext ? 16 : 12);
    if (hasNext) r.set32(end - 12, after);
  }

  function clearGps(ifd) {
    const n = r.count(ifd);
    need(n <= 64);
    for (let i = 0; i < n; i++) {
      const e = r.entry(ifd, i);
      if (GPS_PLACE_TAGS.includes(e.tag)) found = true;
      need(TYPE_SIZE[e.type] && e.size <= 65536);
      if (e.size > 4) zero(e.data, e.size);
    }
    zero(ifd, Math.min(2 + n * 12 + 4, tiff.length - ifd));
  }

  const first = r.u32(4);
  const queue = [first];
  const seen = new Set();
  while (queue.length) {
    const ifd = queue.shift();
    if (!ifd || seen.has(ifd)) continue;
    need(seen.size < 32);
    seen.add(ifd);
    for (let i = 0; i < r.count(ifd); i++) {
      const e = r.entry(ifd, i);
      if (e.tag === TAG.gps) {
        need(e.n === 1);
        clearGps(r.value(e));
        dropEntry(ifd, i--);
      } else if (e.tag === TAG.xmp && e.size > 4) {
        need(e.data + e.size <= tiff.length && ++looked <= 4);
        if (namesPlace(tiff.subarray(e.data, e.data + e.size))) {
          found = true;
          zero(e.data, e.size);
          dropEntry(ifd, i--);
        }
      } else if (e.tag === TAG.exifIfd || e.tag === TAG.interop) {
        need(queue.length < 64);
        queue.push(r.value(e));
      } else if (e.tag === TAG.subIfds) {
        need(e.n <= 8);
        for (let j = 0; j < e.n; j++) queue.push(r.u32(e.data + j * 4));
      }
    }
    queue.push(r.next(ifd, r.count(ifd)));
  }

  // The small picture inside can carry metadata of its own. It goes if it does.
  const second = r.next(first, r.count(first));
  if (second) {
    let at = 0, length = 0;
    for (let i = 0, n = r.count(second); i < n; i++) {
      const e = r.entry(second, i);
      if (e.tag === TAG.thumbnail) at = r.value(e);
      if (e.tag === TAG.thumbnailLength) length = r.value(e);
    }
    const thumbnail = tiff.subarray(at, at + length);
    if (at && (thumbnail.includes('Exif\0\0') || thumbnail.includes('http://ns.adobe.com/x') || namesPlace(thumbnail))) {
      zero(at, thumbnail.length);
      r.set32(first + 2 + r.count(first) * 12, 0);
    }
  }
  // Whatever else in the block spells out a place, such as a comment.
  need(!namesPlace(tiff));
  return found;
}

// An EXIF block, without the place. When it cannot be read all of it goes, but how to turn the
// picture stays. `tiff` is null when nothing is left to store.
function cleanExif(source) {
  const tiff = Buffer.from(source);
  try {
    return { tiff, found: takeOutPlace(tiff) };
  } catch (err) {
    if (!(err instanceof Damaged)) throw err;
    return { tiff: onlyOrientation(orientationOf(source)), found: namesPlace(source) };
  }
}

// Whether what follows a picture, which is cut off, held a place: a video of a motion photo, or a
// second picture with EXIF of its own.
function trailingHadPlace(tail) {
  if (!tail.length) return false;
  if (tail.includes(Buffer.from('a978797a', 'hex')) || namesPlace(tail)) return true;
  for (let at = tail.indexOf('Exif\0\0'), tries = 0; at >= 0 && tries < 8; at = tail.indexOf('Exif\0\0', at + 6), tries++) {
    if (cleanExif(tail.subarray(at + 6)).found) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// JPEG
// ---------------------------------------------------------------------------

const EXIF_HEAD = 'Exif\0';
const XMP_HEAD = 'http://ns.adobe.com/xap/1.0/\0';
const XMP_MORE = 'http://ns.adobe.com/xmp/extension/\0';

function segment(marker, ...data) {
  const body = Buffer.concat(data);
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

function walkJpeg(buf) {
  const out = [buf.subarray(0, 2)];
  const sizes = [];
  const xmp = []; // { at, data }: decided together, since extended XMP can split a word in two
  const content = []; // C2PA content credentials, also split over segments
  let found = false, scanned = false, at = 2;
  for (;;) {
    need(buf[at] === 0xff);
    while (buf[at + 1] === 0xff) at++;
    const marker = buf[at + 1];
    if (marker === 0xd9) break;
    need(marker !== undefined && marker !== 0x00 && marker !== 0xd8);
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.push(buf.subarray(at, at + 2)); at += 2; continue; }
    need(marker >= 0xc0 && at + 4 <= buf.length);
    const end = at + 2 + buf.readUInt16BE(at + 2);
    need(end >= at + 4 && end <= buf.length);
    const whole = buf.subarray(at, end);
    const data = buf.subarray(at + 4, end);
    const starts = (head) => data.toString('latin1', 0, head.length) === head;
    at = end;
    if (marker >= 0xe0 && marker <= 0xfe) {
      if (marker === 0xe1 && starts(EXIF_HEAD)) {
        const exif = cleanExif(data.subarray(6));
        found ||= exif.found;
        if (exif.tiff) out.push(segment(0xe1, Buffer.from('Exif\0\0'), exif.tiff));
      } else if (marker === 0xe1 && (starts(XMP_HEAD) || starts(XMP_MORE))) {
        const more = starts(XMP_MORE);
        const head = more ? XMP_MORE.length + 40 : XMP_HEAD.length;
        xmp.push({ slot: out.push(whole) - 1, text: data.subarray(head), order: more ? data.readUInt32BE(Math.min(XMP_MORE.length + 36, data.length - 4)) : -1 });
      } else if (marker === 0xeb) {
        content.push({ slot: out.push(whole) - 1, text: data.subarray(16) });
      } else if ((marker === 0xe0 && starts('JFIF\0')) || (marker === 0xe2 && starts('ICC_PROFILE\0')) || (marker === 0xee && starts('Adobe'))) {
        out.push(whole);
      } else if (marker === 0xed || marker === 0xfe) {
        // Captions and copyright. Photoshop can tuck EXIF and XMP in here as well.
        const carries = marker === 0xed && (data.includes(Buffer.from('3842494d0422', 'hex')) || data.includes(Buffer.from('3842494d0424', 'hex')));
        if (namesPlace(data)) found = true;
        else if (!carries) out.push(whole);
      }
      // Anything else an application added is left out.
      continue;
    }
    out.push(whole);
    if ((marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) || marker === 0xde) {
      need(data.length >= 5);
      sizes.push([data.readUInt16BE(3), data.readUInt16BE(1)]);
    }
    if (marker !== 0xda) continue;
    // The picture itself: it runs until a marker that is not a restart or a stuffed byte.
    need(sizes.length);
    scanned = true;
    let i = at;
    for (;;) {
      i = buf.indexOf(0xff, i);
      need(i >= 0 && i + 1 < buf.length);
      const next = buf[i + 1];
      if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) break;
      i += next === 0xff ? 1 : 2;
    }
    out.push(buf.subarray(at, i));
    at = i;
  }
  need(scanned);
  const drop = (parts, place) => {
    for (const { slot } of parts) out[slot] = Buffer.alloc(0);
    found ||= place;
  };
  const extended = xmp.filter((x) => x.order >= 0).sort((a, b) => a.order - b.order);
  if (xmp.some((x) => namesPlace(x.text)) || namesPlace(Buffer.concat(extended.map((x) => x.text)))) drop(xmp, true);
  const credentials = Buffer.concat(content.map((c) => c.text));
  if (namesPlace(credentials) || credentials.includes('Exif\0\0')) drop(content, namesPlace(credentials));
  found ||= trailingHadPlace(buf.subarray(at + 2));
  out.push(buf.subarray(at, at + 2));
  return { sizes, bytes: Buffer.concat(out), found };
}

// ---------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------

// Chunks that draw the picture or say how to show it. eXIf and text are read before they are kept.
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'cICP', 'mDCv', 'cLLi', 'bKGD', 'hIST', 'pHYs', 'sPLT', 'tIME', 'acTL', 'fcTL', 'fdAT', 'iDOT', 'oFFs', 'pCAL', 'sCAL', 'sTER', 'vpAg', 'orNT']);

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0); // zlib.crc32 is newer than Node 22.0
  return Buffer.concat([head, data, crc]);
}

// Packed text is unpacked to be searched, out of one allowance for the whole file. What does not fit
// or does not unpack is left out, and so is every packed chunk after it.
const UNPACK_MAX = 4 * 1024 * 1024;
function inflate(data, allowance) {
  if (allowance.left <= 0) return null;
  try {
    const out = zlib.inflateSync(data, { maxOutputLength: allowance.left });
    allowance.left -= out.length;
    return out;
  } catch {
    allowance.left = 0;
    return null;
  }
}

// A text chunk: whether it stays, and whether what it held was a place.
function pngText(type, data, allowance) {
  const cut = data.indexOf(0);
  if (cut < 1) return { keep: false };
  const keyword = data.toString('latin1', 0, cut);
  let text = data.subarray(cut + 1);
  if (type === 'zTXt') text = inflate(text.subarray(1), allowance);
  if (type === 'iTXt') {
    const packed = text[0] === 1;
    const language = text.indexOf(0, 2);
    const translated = language < 0 ? -1 : text.indexOf(0, language + 1);
    if (translated < 0) return { keep: false };
    text = text.subarray(translated + 1);
    if (packed) text = inflate(text, allowance);
  }
  if (!text) return { keep: false };
  // ImageMagick writes EXIF and XMP out as hex digits, where no word can be found.
  if (/^raw profile type (exif|app1|xmp)/i.test(keyword)) {
    const hex = text.toString('latin1').replace(/^\s*\S+\s+\d+\s+/, '').replace(/\s+/g, '');
    const raw = Buffer.from(hex, 'hex');
    const exif = raw.toString('latin1', 0, 4) === 'Exif' ? raw.subarray(6) : raw;
    return { keep: false, place: namesPlace(raw) || cleanExif(exif).found };
  }
  const place = namesPlace(text);
  return { keep: !place, place };
}

function walkPng(buf) {
  const out = [PNG_SIGNATURE];
  const sizes = [];
  const allowance = { left: UNPACK_MAX };
  let found = false, pixels = false, at = 8;
  for (;;) {
    need(at + 12 <= buf.length);
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const end = at + 12 + length;
    need(end <= buf.length && /^[A-Za-z]{4}$/.test(type));
    const data = buf.subarray(at + 8, at + 8 + length);
    let whole = buf.subarray(at, end);
    need((type === 'IHDR') === (at === 8));
    if (type === 'IHDR') {
      need(length === 13);
      sizes.push([data.readUInt32BE(0), data.readUInt32BE(4)]);
    }
    if (type === 'fcTL') {
      need(length === 26);
      sizes.push([data.readUInt32BE(4), data.readUInt32BE(8)]);
    }
    pixels ||= type === 'IDAT';
    at = end;
    if (type === 'eXIf') {
      const exif = cleanExif(data);
      found ||= exif.found;
      whole = exif.tiff && pngChunk('eXIf', exif.tiff);
    } else if (['tEXt', 'zTXt', 'iTXt'].includes(type)) {
      const text = pngText(type, data, allowance);
      found ||= !!text.place;
      if (!text.keep) whole = null;
    } else if (type === 'caBX') {
      const place = namesPlace(data);
      found ||= place;
      if (place || data.includes('Exif\0\0')) whole = null;
    } else if (!PNG_KEEP.has(type)) {
      // A chunk with a capital first letter is one a viewer may not skip.
      need(type[0] >= 'a');
      whole = null;
    }
    if (whole) out.push(whole);
    if (type === 'IEND') break;
  }
  need(pixels);
  found ||= trailingHadPlace(buf.subarray(at));
  return { sizes, bytes: Buffer.concat(out), found };
}

// ---------------------------------------------------------------------------
// WebP
// ---------------------------------------------------------------------------

function riffChunk(fourcc, data) {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
}

function riffChunks(buf) {
  const chunks = [];
  for (let at = 0; at < buf.length;) {
    need(at + 8 <= buf.length);
    const length = buf.readUInt32LE(at + 4);
    need(at + 8 + length <= buf.length);
    chunks.push({ fourcc: buf.toString('latin1', at, at + 4), data: buf.subarray(at + 8, at + 8 + length) });
    at += 8 + length + (length % 2);
  }
  return chunks;
}

function webpSize(fourcc, data) {
  if (fourcc === 'VP8 ') {
    need(data.length >= 10 && data.toString('hex', 3, 6) === '9d012a');
    return [data.readUInt16LE(6) & 0x3fff, data.readUInt16LE(8) & 0x3fff];
  }
  need(data.length >= 5 && data[0] === 0x2f);
  const bits = data.readUInt32LE(1);
  return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
}

function walkWebp(buf) {
  const total = buf.readUInt32LE(4) + 8;
  need(total >= 12 && total <= buf.length);
  const sizes = [];
  const out = [];
  let found = false, pixels = false, flags = null;
  for (const { fourcc, data } of riffChunks(buf.subarray(12, total))) {
    let kept = data;
    if (fourcc === 'VP8X') {
      need(data.length >= 10 && !out.length);
      sizes.push([data.readUIntLE(4, 3) + 1, data.readUIntLE(7, 3) + 1]);
      kept = flags = Buffer.from(data);
    } else if (fourcc === 'VP8 ' || fourcc === 'VP8L') {
      sizes.push(webpSize(fourcc, data));
      pixels = true;
    } else if (fourcc === 'ANMF') {
      need(data.length >= 16);
      sizes.push([data.readUIntLE(6, 3) + 1, data.readUIntLE(9, 3) + 1]);
      const inside = riffChunks(data.subarray(16)).filter((c) => ['ALPH', 'VP8 ', 'VP8L'].includes(c.fourcc));
      for (const c of inside) if (c.fourcc !== 'ALPH') sizes.push(webpSize(c.fourcc, c.data));
      kept = Buffer.concat([data.subarray(0, 16), ...inside.map((c) => riffChunk(c.fourcc, c.data))]);
      pixels = true;
    } else if (fourcc === 'EXIF') {
      const exif = cleanExif(data.toString('latin1', 0, 4) === 'Exif' ? data.subarray(6) : data);
      found ||= exif.found;
      kept = exif.tiff;
    } else if (fourcc === 'XMP ') {
      if (namesPlace(data)) { found = true; kept = null; }
    } else if (!['ALPH', 'ANIM', 'ICCP'].includes(fourcc)) {
      kept = null;
    }
    if (kept) out.push({ fourcc, data: kept });
  }
  need(pixels);
  // The header says which of the two are there.
  if (flags) {
    if (!out.some((c) => c.fourcc === 'EXIF')) flags[0] &= ~0x08;
    if (!out.some((c) => c.fourcc === 'XMP ')) flags[0] &= ~0x04;
  }
  const body = Buffer.concat([Buffer.from('WEBP'), ...out.map((c) => riffChunk(c.fourcc, c.data))]);
  const head = Buffer.from('RIFF\0\0\0\0', 'latin1');
  head.writeUInt32LE(body.length, 4);
  found ||= trailingHadPlace(buf.subarray(total));
  return { sizes, bytes: Buffer.concat([head, body]), found };
}

// ---------------------------------------------------------------------------
// GIF
// ---------------------------------------------------------------------------

function walkGif(buf) {
  need(buf.length >= 13);
  const table = (packed) => (packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0);
  const sizes = [[buf.readUInt16LE(6), buf.readUInt16LE(8)]];
  let at = 13 + table(buf[10]);
  need(at <= buf.length);
  const out = [buf.subarray(0, at)];
  let found = false, frames = 0;
  // Sub-blocks: a length, that many bytes, and a zero length at the end.
  const skip = (from) => {
    let i = from;
    for (;;) {
      need(i < buf.length);
      if (!buf[i]) return i + 1;
      i += 1 + buf[i];
    }
  };
  // Many writers leave out the last byte. What was read up to here is still the whole picture.
  while (at < buf.length && buf[at] !== 0x3b) {
    const start = at;
    if (buf[at] === 0x2c) {
      need(at + 11 <= buf.length);
      const [left, top, width, height] = [1, 3, 5, 7].map((i) => buf.readUInt16LE(start + i));
      sizes.push([Math.max(left + width, width), Math.max(top + height, height)]);
      at = skip(at + 11 + table(buf[at + 9]));
      frames++;
      out.push(buf.subarray(start, at));
    } else {
      need(buf[at] === 0x21 && at + 2 < buf.length);
      const label = buf[at + 1];
      at = skip(at + 2);
      const block = buf.subarray(start, at);
      const place = namesPlace(block);
      found ||= place;
      const app = label === 0xff ? block.toString('latin1', 3, 14) : '';
      const keep = label === 0xf9 || ((label === 0xfe || label === 0x01) && !place)
        || ['NETSCAPE2.0', 'ANIMEXTS1.0', 'ICCRGBG1012'].includes(app) || (app === 'XMP DataXMP' && !place);
      if (keep) out.push(block);
    }
  }
  need(frames);
  found ||= trailingHadPlace(buf.subarray(at + 1));
  out.push(Buffer.from([0x3b]));
  // A first screen of 0 by 0 takes its size from the frames.
  return { sizes: sizes.filter(([w, h]) => w && h), bytes: Buffer.concat(out), found };
}

const WALKERS = { png: walkPng, jpg: walkJpeg, webp: walkWebp, gif: walkGif };
const KIND_NAMES = { png: 'PNG', jpg: 'JPEG', webp: 'WebP', gif: 'GIF' };

// A picture ready to store, from bytes that may be anything.
export function prepareImage(buf, name = 'This picture') {
  const kind = imageKind(buf);
  if (!kind) throw new ApiError(400, `${name} is not a PNG, JPEG, WebP or GIF picture.`);
  if (buf.length > IMAGE_MAX_BYTES) {
    throw new ApiError(400, `${name} is too large (${buf.length} bytes). The limit is ${IMAGE_MAX_BYTES / (1024 * 1024)} MB. Make it smaller and try again.`);
  }
  let walked;
  try {
    walked = WALKERS[kind](buf);
    need(walked.sizes.length && walked.sizes.every(([w, h]) => w && h));
  } catch (err) {
    if (!(err instanceof Damaged) && !(err instanceof RangeError)) throw err;
    throw new ApiError(400, `${name} cannot be read as a ${KIND_NAMES[kind]} picture: it is cut off or damaged. Save it again, then publish that copy.`);
  }
  // The largest of the canvas and every frame, which is what a decoder would set aside.
  const [width, height] = walked.sizes.reduce(([w, h], [a, b]) => [Math.max(w, a), Math.max(h, b)], [0, 0]);
  if (width * height > IMAGE_MAX_PIXELS) {
    throw new ApiError(400, `${name} is ${width} by ${height} pixels, more than 100 megapixels. Make it smaller, then publish that copy.`);
  }
  return { bytes: walked.bytes, kind, width, height, removedLocation: walked.found };
}
