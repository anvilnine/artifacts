// Pictures: PNG, JPEG, WebP and GIF, published as type `image`.
//
// The bytes decide the kind, never a name or a header. Every picture is walked block by block before
// it is stored, for three reasons: its width and height have to be known so that no browser is given
// more than IMAGE_MAX_PIXELS to decode, whatever follows the picture is cut off, and the place a
// photo was taken is taken out. Nothing is decoded or encoded again, so the picture stays as it was.
//
// What is stored is only what the walk kept. A block this file does not know is left out, so that no
// location goes along inside something nobody looked at. The walk works on files sent by anybody, so
// it also bounds how much it will do for one: blocks, directory entries, unpacking and searching.

import zlib from 'node:zlib';
import { ApiError } from './errors.js';
import { crc32 } from './qr.js';

export const IMAGE_MAX_BYTES = 7 * 1024 * 1024; // as base64 in a JSON body, like a PDF, see lib/pdf.js
export const IMAGE_MAX_PIXELS = 100_000_000;
export const LOCATION_NOTE = 'We removed where this photo was taken.';
export const TOWN_NOTE = 'We removed the exact place from this photo. Its caption still names a town or country.';
export const TYPED_NOTE = 'We removed the exact place from this photo. Its caption may still name the place.';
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

export const imageTooLarge = (name, bytes) =>
  `${name} is too large (${bytes} bytes). The limit is ${IMAGE_MAX_BYTES / (1024 * 1024)} MB. Make it smaller and try again.`;

// The bytes of a picture: sent as base64 in `content`, or as they are.
export function parseImageContent(value, name = 'This picture') {
  const raw = Buffer.isBuffer(value);
  if (!raw && (typeof value !== 'string' || !value.trim())) {
    throw new ApiError(400, 'content (base64-encoded picture bytes) is required for an image artifact');
  }
  // `base64 photo.jpg` wraps its lines, and a browser's FileReader leaves a data: prefix.
  const buf = raw ? value : Buffer.from(value.trim().replace(/^data:[^,]{0,100};base64,/i, '').replace(/\s+/g, ''), 'base64');
  if (sniffImageType(buf)) return buf;
  // Text sent as it is, or text in base64.
  const start = `${raw ? '' : value.slice(0, 2048)}\n${buf.toString('utf8', 0, 2048)}`;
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

// More than any picture or animation holds. A file that is only blocks is refused.
const BLOCKS_MAX = 50_000;

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

// GPS as metadata writes it, in words and in binary alike: exif:GPSLatitude, drone-dji:GpsLongtitude,
// and the ISO6709 of a video. The middle never crosses a second "gps", which keeps the search linear.
const GPS_WORDS = /gps(?:(?!gps)[\w.:-]){0,16}?(?:lat|lon|lng|pos|coord|area|alt)|iso6709/i;
// In words meant to be read, also a latitude or longitude with a number after it: drone-dji:Latitude,
// georss:point, "Lat: N 48.15", "GPS: 48.15". Not searched in pixels or other binary data.
// Latitude and longitude count inside a longer name too, as in CameraLatitude.
const NUMBERED = /(?:latitude|longitude|geo:lat|geo:long|georss:point|\b(?:lat|lon|gps|coordinates?))\W{0,24}(?:[NSEW]\W{0,4})?\d+(?:[.,]\d|\s?\xc2?\xb0)/i;
// Digits that may be coordinates, in words a person wrote. These stay theirs, and the note says so.
const TYPED = /\d[.,]\d{4}|\d\.\d{2,}\s*[,;\s]\s*-?\d{1,3}\.\d{2,}|\d\s?\xc2?\xb0|\b[NSEW]\s?\d{1,3}\.\d{2}/;
// A town or a country in a field of its own that has something in it: as XMP names the fields, also
// with a list of languages inside, and as IPTC numbers them.
const XMP_TOWN = /(?:photoshop|Iptc4xmp(?:Core|Ext)):(?:City|State|Country(?:Name|Code)?|Location(?:Name)?|Sublocation|ProvinceState)(?:\s*=\s*(?:"(?!")|'(?!'))|>(?:\s*<rdf:[^<>]{0,60}>){0,3}\s*(?![\s<]))/;
const IPTC_TOWN = /\x1c\x02[\x1b\x5a\x5c\x5f\x64\x65](?!\x00\x00)/;
const TOWN_FIELD = /^(city|state|province|country|sublocation)$/i;
// The fields of XMP that hold a person's words. The rest is full of the camera's numbers.
const XMP_WORDS = /(?:dc:(?:description|title)|photoshop:Headline|exif:UserComment|tiff:ImageDescription|:Latitude|:Longitude)(?:\s*=\s*"([^"]{0,500})|[^<>]{0,60}>(?:\s*<rdf:[^<>]{0,60}>){0,3}([^<]{0,500}))/g;
// XMP and other text can carry whole pictures as base64, whose letters spell anything. A long run is
// left out of the search, but one that starts EXIF of its own counts as a place: it is not unpacked.
const BASE64_RUN = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{200,}/g;
const BASE64_EXIF = /RXhpZgAA|V4aWYAA|FeGlmAA/;
const xmpNamesTown = (bytes) => XMP_TOWN.test(letters(bytes));
const iptcNamesTown = (bytes) => IPTC_TOWN.test(bytes.toString('latin1'));
const typedPlace = (bytes) => TYPED.test(letters(bytes));
function xmpTypedPlace(bytes) {
  let seen = 0;
  for (const [, attribute, element] of letters(bytes).matchAll(XMP_WORDS)) {
    if (TYPED.test(attribute ?? element) || ++seen >= 64) return true;
  }
  return false;
}

// NUL bytes are dropped first, which also reads UTF-16 and UTF-32. Kept while the bytes are, since one
// block is searched for several things.
const readings = new WeakMap();
function letters(bytes) {
  let text = readings.get(bytes);
  if (text === undefined) {
    text = bytes.toString('latin1');
    if (bytes.includes(0)) text = text.replace(/\0+/g, '');
    readings.set(bytes, text);
  }
  return text;
}
const namesGps = (bytes) => GPS_WORDS.test(letters(bytes));
const spellsPlace = (text) => GPS_WORDS.test(text) || NUMBERED.test(text);
function namesPlace(bytes) {
  const text = letters(bytes);
  // Long runs are only taken out when something was found, which spares that work for most files.
  return BASE64_EXIF.test(text) || (spellsPlace(text) && spellsPlace(text.replace(BASE64_RUN, ' ')));
}

// What one walk learns about places.
//   found   one was read and taken out
//   unread  metadata was dropped that could not be read, so it might have held one
//   stays   an exact one may still be in a part we keep, so nothing is claimed
//   town    a caption we keep names a town or a country, which the owner is told along with the rest
//   typed   words we keep hold digits that may be coordinates, which the owner is told as well
//   gone    what was left out without a search, searched once at the end
const report = () => ({ found: false, unread: false, stays: false, town: false, typed: false, turned: false, gone: [], exifs: 0, blocks: 0 });
const block = (said) => need(++said.blocks <= BLOCKS_MAX);

// ---------------------------------------------------------------------------
// EXIF
// ---------------------------------------------------------------------------

const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const TAG = { thumbnail: 0x201, thumbnailLength: 0x202, orientation: 0x112, subIfds: 0x14a, xmp: 0x2bc, exifIfd: 0x8769, gps: 0x8825, maker: 0x927c, interop: 0xa005, iptc: 0x83bb };
// ImageDescription, UserComment, and the title, comment and subject that Windows writes.
const CAPTION_TAGS = [0x10e, 0x9286, 0x9c9b, 0x9c9c, 0x9c9f];
// Latitude, longitude, where it was heading, and a place in words.
const GPS_PLACE_TAGS = [2, 4, 20, 22, 28];
const ENTRIES_MAX = 10_000;
const EXIFS_MAX = 8;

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

// Turned a quarter, so that the picture is shown with its width and height the other way round.
const quarterTurned = (tiff) => tiff !== null && orientationOf(tiff) >= 5;

// EXIF that says how to turn the picture and nothing else.
function onlyOrientation(orientation) {
  if (orientation === 1) return null;
  const tiff = Buffer.from('49492a0008000000010012010300010000000000000000000000', 'hex');
  tiff.writeUInt16LE(orientation, 18);
  return tiff;
}

// Takes the location out of a copy of an EXIF block, in place: values are zeroed and the entries that
// point to them are removed. Nothing else moves, so every other offset stays right. A maker note goes
// too: its layout is the camera maker's own, and it can hold a preview with a location of its own.
// `inside` is a block found within another one, which is not looked into any further.
function takeOutPlace(tiff, said, inside) {
  const r = tiffReader(tiff);
  // Nothing is ever zeroed in the first 8 bytes: an offset that points there is made up.
  const zero = (at, size) => { need(at >= 8 && at + size <= tiff.length); tiff.fill(0, at, at + size); };
  // A camera writes one of each. A block that asks for many is not read at all.
  let moved = 0, looked = 0, entries = 0;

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
      if (GPS_PLACE_TAGS.includes(e.tag)) said.found = true;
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
    need((entries += r.count(ifd)) <= ENTRIES_MAX);
    for (let i = 0; i < r.count(ifd); i++) {
      const e = r.entry(ifd, i);
      if (e.tag === TAG.gps) {
        need(e.n === 1);
        clearGps(r.value(e));
        dropEntry(ifd, i--);
      } else if (e.tag === TAG.maker) {
        if (e.size > 4 && e.data < tiff.length) {
          need(e.data >= 8);
          const note = tiff.subarray(e.data, e.data + e.size);
          said.gone.push(Buffer.from(note));
          note.fill(0);
        }
        dropEntry(ifd, i--);
      } else if ((e.tag === TAG.xmp || e.tag === TAG.iptc) && e.size > 4) {
        need(e.data + e.size <= tiff.length && ++looked <= 4);
        const caption = tiff.subarray(e.data, e.data + e.size);
        if (namesPlace(caption)) {
          said.found = true;
          zero(e.data, e.size);
          dropEntry(ifd, i--);
        } else if (e.tag === TAG.xmp) {
          said.town ||= xmpNamesTown(caption);
          said.typed ||= xmpTypedPlace(caption);
        } else {
          said.town ||= iptcNamesTown(caption);
          said.typed ||= typedPlace(caption);
        }
      } else if (CAPTION_TAGS.includes(e.tag) && e.data < tiff.length) {
        said.typed ||= typedPlace(tiff.subarray(e.data, e.data + Math.min(e.size, 2048)));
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
  let at = 0, length = 0;
  const second = r.next(first, r.count(first));
  if (second) {
    for (let i = 0, n = r.count(second); i < n; i++) {
      const e = r.entry(second, i);
      if (e.tag === TAG.thumbnail) at = r.value(e);
      if (e.tag === TAG.thumbnailLength) length = r.value(e);
    }
    const small = tiff.subarray(at, at + length);
    if (at && (small.includes('Exif\0\0') || small.includes('http://ns.adobe.com/x') || namesGps(small))) {
      need(at >= 8);
      said.gone.push(Buffer.from(small));
      small.fill(0);
      r.set32(first + 2 + r.count(first) * 12, 0);
    }
  }
  // Whatever else in the block spells out a place, such as a comment, or a second EXIF block with a
  // place that some tag holds. The small picture's pixels are searched for GPS words only.
  const words = at ? Buffer.concat([tiff.subarray(0, at), tiff.subarray(at + length)]) : tiff;
  let elsewhere = namesGps(tiff) || namesPlace(words);
  for (let i = words.indexOf('Exif\0\0'), tries = 0; !inside && !elsewhere && i >= 0; i = words.indexOf('Exif\0\0', i + 6)) {
    need(++tries <= 4);
    elsewhere = exifHadPlace(words.subarray(i, i + 65536));
  }
  if (elsewhere) said.found = true;
  need(!elsewhere);
}

// An EXIF block, without the place. When it cannot be read all of it goes, but how to turn the
// picture stays. Answers null when nothing is left to store.
function cleanExif(source, said, inside = false) {
  // Some writers put the JPEG's "Exif" head in front where there is none to be.
  while (source.length > 6 && source.toString('latin1', 0, 4) === 'Exif') source = source.subarray(6);
  const tiff = Buffer.from(source);
  try {
    takeOutPlace(tiff, said, inside);
    // Walked once more: offsets can point anywhere, so a block is kept only if a second walk of it
    // finds nothing to change.
    const again = Buffer.from(tiff);
    takeOutPlace(again, report(), inside);
    need(again.equals(tiff));
    return tiff;
  } catch (err) {
    if (!(err instanceof Damaged)) throw err;
    // Too short to hold a place, or dropped unread.
    said.unread ||= source.length > 40;
    return onlyOrientation(orientationOf(source));
  }
}

// Whether a block that is not kept held a place. One that cannot be read might have. `guessed` is for
// bytes that only look like the start of a block, as camera makers' own data can: those count when a
// place is read in them.
function exifHadPlace(source, guessed = false) {
  const said = report();
  cleanExif(source, said, true);
  return said.found || (!guessed && said.unread);
}

// Whether what was left out without a search held a place: the video of a motion photo, a second
// picture, a maker note, a block of another program.
function heldPlace(gone) {
  if (!gone.length) return false;
  const all = Buffer.concat(gone);
  if (all.includes(Buffer.from('a978797a', 'hex')) || namesGps(all)) return true;
  let tries = 0;
  for (const head of ['Exif\0\0', 'II*\0', 'MM\0*', '<x:xmpmeta']) {
    for (let at = all.indexOf(head); at >= 0 && tries < 16; at = all.indexOf(head, at + 4), tries++) {
      const here = all.subarray(at, at + 65536);
      if (head === '<x:xmpmeta' ? namesPlace(here) : exifHadPlace(here, head !== 'Exif\0\0')) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Photoshop data
// ---------------------------------------------------------------------------

// Its blocks, each with an id, a name, a length and its content.
function photoshopBlocks(data) {
  const blocks = [];
  for (let at = data.indexOf('8BIM'), n = 0; at >= 0 && n < 256; at = data.indexOf('8BIM', at + 4), n++) {
    if (at + 12 > data.length) break;
    const name = 1 + data[at + 6];
    const sizeAt = at + 6 + name + (name % 2);
    if (sizeAt + 4 > data.length) continue;
    blocks.push({ id: data.readUInt16BE(at + 4), content: data.subarray(sizeAt + 4, sizeAt + 4 + data.readUInt32BE(sizeAt)) });
  }
  return blocks;
}

// Photoshop data, from a JPEG or written out in a PNG. Answers whether it stays: captions and copyright
// do, but not data that carries EXIF or XMP of its own, or spells out GPS.
function keepsPhotoshop(data, said) {
  const blocks = photoshopBlocks(data);
  let carries = false;
  for (const { id, content } of blocks) {
    if (id === 0x0422 || id === 0x0423) {
      carries = true;
      said.found ||= exifHadPlace(content.subarray(0, 65536));
    } else if (id === 0x0424) {
      carries = true;
      said.found ||= namesPlace(content);
    }
  }
  // Captions are searched as other captions are. Past 256 blocks the rest was not looked at.
  const captions = blocks.filter(({ id }) => id === 0x0404).map(({ content }) => content);
  const place = namesGps(data) || captions.some(namesPlace);
  said.found ||= place;
  said.unread ||= blocks.length >= 256;
  if (carries || place || blocks.length >= 256) return false;
  said.town ||= captions.some(iptcNamesTown);
  said.typed ||= captions.some(typedPlace);
  return true;
}

// ---------------------------------------------------------------------------
// JPEG
// ---------------------------------------------------------------------------

const EXIF_HEAD = 'Exif\0';
const XMP_HEAD = 'http://ns.adobe.com/xap/1.0/\0';
const XMP_MORE = 'http://ns.adobe.com/xmp/extension/\0';
const PHOTOSHOP_HEAD = 'Photoshop 3.0\0';

function segment(marker, ...data) {
  const body = Buffer.concat(data);
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

// Where the data of a scan ends: at the first marker that is not a restart, a stuffed byte or filling.
// Byte by byte, so that a file made of such bytes costs no more than another.
function endOfScan(buf, from) {
  for (let i = from; i + 1 < buf.length; i++) {
    if (buf[i] !== 0xff) continue;
    const next = buf[i + 1];
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) i++;
    else if (next !== 0xff) return i;
  }
  throw new Damaged();
}

function walkJpeg(buf, said) {
  const out = [buf.subarray(0, 2)];
  const sizes = [];
  const xmp = []; // decided together, since extended XMP can split a word in two
  const credentials = []; // C2PA content credentials, also split over segments
  const photoshop = []; // one of its blocks can run over several segments
  let scanned = false, at = 2;
  // A segment whose fate is decided after the walk.
  const hold = (list, whole, text, order, id = '') => list.push({ slot: out.push(whole) - 1, text, order, id });
  for (;;) {
    block(said);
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
        need(++said.exifs <= EXIFS_MAX);
        const tiff = cleanExif(data.subarray(6), said);
        said.turned ||= quarterTurned(tiff);
        if (tiff) out.push(segment(0xe1, Buffer.from('Exif\0\0'), tiff));
      } else if (marker === 0xe1 && starts(XMP_HEAD)) {
        hold(xmp, whole, data.subarray(XMP_HEAD.length), -1);
      } else if (marker === 0xe1 && starts(XMP_MORE)) {
        // After the head: an id of 32 bytes, the whole length, where this part belongs, the part.
        need(data.length >= XMP_MORE.length + 40);
        hold(xmp, whole, data.subarray(XMP_MORE.length + 40), data.readUInt32BE(XMP_MORE.length + 36), data.toString('latin1', XMP_MORE.length, XMP_MORE.length + 32));
      } else if (marker === 0xeb) {
        hold(credentials, whole, data.subarray(16));
      } else if (marker === 0xed) {
        hold(photoshop, whole, data.subarray(starts(PHOTOSHOP_HEAD) ? PHOTOSHOP_HEAD.length : 0));
      } else if (marker === 0xfe) {
        if (namesPlace(data)) said.found = true;
        else {
          said.typed ||= typedPlace(data);
          out.push(whole);
        }
      } else if (marker === 0xe2 && starts('ICC_PROFILE\0')) {
        said.stays ||= namesGps(data);
        out.push(whole);
      } else if ((marker === 0xe0 && starts('JFIF\0')) || (marker === 0xee && starts('Adobe'))) {
        out.push(whole);
      } else {
        // Anything else an application added is left out.
        said.gone.push(data);
      }
      continue;
    }
    out.push(whole);
    if ((marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) || marker === 0xde) {
      need(data.length >= 5);
      sizes.push([data.readUInt16BE(3), data.readUInt16BE(1)]);
    }
    if (marker !== 0xda) continue;
    need(sizes.length);
    scanned = true;
    const stop = endOfScan(buf, at);
    out.push(buf.subarray(at, stop));
    at = stop;
  }
  need(scanned);

  const drop = (parts) => { for (const { slot } of parts) out[slot] = Buffer.alloc(0); };
  const texts = (parts) => Buffer.concat(parts.map((p) => p.text));
  const extended = texts(xmp.filter((x) => x.order >= 0).sort((a, b) => a.id.localeCompare(b.id) || a.order - b.order));
  if (xmp.some((x) => x.order < 0 && namesPlace(x.text)) || namesPlace(extended)) {
    said.found = true;
    drop(xmp);
  } else {
    said.town ||= xmpNamesTown(texts(xmp));
    said.typed ||= xmpTypedPlace(texts(xmp));
  }
  // Signatures and pictures, where only the full name of a GPS field means anything.
  const signed = texts(credentials);
  if (namesGps(signed)) {
    said.found = true;
    drop(credentials);
  } else if (signed.includes('Exif\0\0')) {
    said.gone.push(signed);
    drop(credentials);
  }
  if (photoshop.length && !keepsPhotoshop(texts(photoshop), said)) drop(photoshop);
  said.gone.push(buf.subarray(at + 2));
  out.push(buf.subarray(at, at + 2));
  return { sizes, bytes: Buffer.concat(out) };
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

// Packed text is unpacked to be searched, out of one allowance for the whole file, in bytes and in
// chunks. What does not fit or does not unpack is left out, and so is every packed chunk after it.
const UNPACK_MAX = 4 * 1024 * 1024;
const UNPACKS_MAX = 64;
function inflate(data, allowance) {
  if (allowance.left <= 0 || --allowance.calls < 0) return null;
  try {
    const out = zlib.inflateSync(data, { maxOutputLength: allowance.left });
    allowance.left -= out.length;
    return out;
  } catch {
    allowance.left = 0;
    return null;
  }
}

// ImageMagick writes EXIF, XMP and Photoshop data out as hex digits, where no word can be found.
function keepsProfile(kind, text, said) {
  const raw = Buffer.from(text.toString('latin1').replace(/^\s*\S+\s+\d+\s+/, '').replace(/\s+/g, ''), 'hex');
  if (kind === 'exif' || kind === 'app1') {
    said.found ||= namesPlace(raw) || exifHadPlace(raw);
    return false;
  }
  if (kind === 'xmp') {
    said.found ||= namesPlace(raw);
    return false;
  }
  return keepsPhotoshop(raw, said);
}

// Whether a text chunk stays.
function keepsText(type, data, allowance, said) {
  const cut = data.indexOf(0);
  if (cut < 1 || cut > 79) { // a name has 1 to 79 bytes
    said.gone.push(data);
    return false;
  }
  const keyword = data.toString('latin1', 0, cut);
  // A field named for a place goes, whatever it holds. This needs no unpacking.
  if (/(?:^|:)\s*(?:geo[ _-]?)?location$/i.test(keyword) || namesGps(data.subarray(0, cut))) {
    said.found = true;
    return false;
  }
  let text = data.subarray(cut + 1);
  if (type === 'zTXt') text = inflate(text.subarray(1), allowance);
  if (type === 'iTXt') {
    const packed = text[0] === 1;
    const language = text.indexOf(0, 2);
    const translated = language < 0 ? -1 : text.indexOf(0, language + 1);
    if (translated < 0) {
      said.gone.push(data);
      return false;
    }
    text = text.subarray(translated + 1);
    if (packed) text = inflate(text, allowance);
  }
  if (!text) {
    // Not unpacked, so not read. A carrier of metadata might have held a place.
    said.unread ||= /^(xml:com\.adobe\.xmp|raw profile type )/i.test(keyword);
    return false;
  }
  const profile = /^raw profile type ([\w-]+)/i.exec(keyword)?.[1].toLowerCase();
  if (profile) return keepsProfile(profile, text, said);
  // The name and the value together too: "geo:lat" and "48.1".
  if (namesPlace(text) || namesPlace(Buffer.concat([data.subarray(0, cut), Buffer.from(' '), text.subarray(0, 64)]))) {
    said.found = true;
    return false;
  }
  if (keyword === 'XML:com.adobe.xmp') {
    said.town ||= xmpNamesTown(text);
    said.typed ||= xmpTypedPlace(text);
  } else {
    said.town ||= xmpNamesTown(text) || (TOWN_FIELD.test(keyword) && text.length > 0);
    said.typed ||= typedPlace(text);
  }
  return true;
}

function walkPng(buf, said) {
  const out = [PNG_SIGNATURE];
  const sizes = [];
  const allowance = { left: UNPACK_MAX, calls: UNPACKS_MAX };
  let pixels = false, at = 8;
  for (;;) {
    block(said);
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
      need(++said.exifs <= EXIFS_MAX);
      const tiff = cleanExif(data, said);
      said.turned ||= quarterTurned(tiff);
      whole = tiff && pngChunk('eXIf', tiff);
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      if (!keepsText(type, data, allowance, said)) whole = null;
    } else if (type === 'caBX') {
      if (namesGps(data)) {
        said.found = true;
        whole = null;
      } else if (data.includes('Exif\0\0')) {
        said.gone.push(data);
        whole = null;
      }
    } else if (!PNG_KEEP.has(type)) {
      // A chunk with a capital first letter is one a viewer may not skip.
      need(type[0] >= 'a');
      said.gone.push(data);
      // An old draft packed EXIF into a chunk of its own, with or without a byte for the method.
      if (type === 'zxIf') said.gone.push(inflate(data.subarray(data[0] === 0x78 ? 0 : 1), allowance) ?? Buffer.alloc(0));
      whole = null;
    }
    if (whole) out.push(whole);
    if (type === 'IEND') break;
  }
  need(pixels);
  said.gone.push(buf.subarray(at));
  return { sizes, bytes: Buffer.concat(out) };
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

function riffChunks(buf, said) {
  const chunks = [];
  for (let at = 0; at < buf.length;) {
    block(said);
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

function walkWebp(buf, said) {
  const total = buf.readUInt32LE(4) + 8;
  need(total >= 12 && total <= buf.length);
  const sizes = [];
  const out = [];
  let pixels = false, flags = null;
  for (const { fourcc, data } of riffChunks(buf.subarray(12, total), said)) {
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
      const inside = [];
      for (const c of riffChunks(data.subarray(16), said)) {
        if (c.fourcc === 'ALPH') inside.push(c);
        else if (c.fourcc === 'VP8 ' || c.fourcc === 'VP8L') { sizes.push(webpSize(c.fourcc, c.data)); inside.push(c); }
        else said.gone.push(c.data);
      }
      kept = Buffer.concat([data.subarray(0, 16), ...inside.map((c) => riffChunk(c.fourcc, c.data))]);
      pixels = true;
    } else if (fourcc === 'EXIF') {
      need(++said.exifs <= EXIFS_MAX);
      kept = cleanExif(data, said);
      said.turned ||= quarterTurned(kept);
    } else if (fourcc === 'XMP ') {
      if (namesPlace(data)) {
        said.found = true;
        kept = null;
      } else {
        said.town ||= xmpNamesTown(data);
        said.typed ||= xmpTypedPlace(data);
      }
    } else if (fourcc === 'ICCP') {
      said.stays ||= namesGps(data);
    } else if (fourcc !== 'ALPH' && fourcc !== 'ANIM') {
      said.gone.push(data);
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
  said.gone.push(buf.subarray(total));
  return { sizes, bytes: Buffer.concat([head, body]) };
}

// ---------------------------------------------------------------------------
// GIF
// ---------------------------------------------------------------------------

// The words of an extension without the length bytes between its parts.
function joined(extension) {
  const out = Buffer.allocUnsafe(extension.length);
  let to = 0;
  for (let i = 2; extension[i]; i += 1 + extension[i]) to += extension.copy(out, to, i + 1, i + 1 + extension[i]);
  return out.subarray(0, to);
}

const GIF_PLAYS = ['NETSCAPE2.0', 'ANIMEXTS1.0', 'ICCRGBG1012'];

// Whether an extension stays.
function keepsExtension(extension, said) {
  const label = extension[1];
  if (label === 0xf9) return true; // how long a frame is shown, and what is clear in it
  if (label === 0xfe || label === 0x01) {
    const words = joined(extension);
    if (!namesPlace(extension) && !namesPlace(words)) {
      said.typed ||= typedPlace(words);
      return true;
    }
  } else if (label === 0xff) {
    const app = extension.toString('latin1', 3, 14);
    if (GIF_PLAYS.includes(app) && !namesGps(extension)) return true;
    if (app === 'XMP DataXMP' && !namesPlace(extension)) {
      said.town ||= xmpNamesTown(extension);
      said.typed ||= xmpTypedPlace(extension);
      return true;
    }
    if (app !== 'XMP DataXMP') {
      said.gone.push(extension);
      return false;
    }
  } else {
    said.gone.push(extension);
    return false;
  }
  said.found = true;
  return false;
}

function walkGif(buf, said) {
  need(buf.length >= 13);
  const table = (packed) => (packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0);
  const sizes = [[buf.readUInt16LE(6), buf.readUInt16LE(8)]];
  let at = 13 + table(buf[10]);
  need(at <= buf.length);
  const out = [buf.subarray(0, at)];
  let frames = 0;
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
    block(said);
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
      at = skip(at + 2);
      const extension = buf.subarray(start, at);
      if (keepsExtension(extension, said)) out.push(extension);
    }
  }
  need(frames);
  said.gone.push(buf.subarray(at + 1));
  out.push(Buffer.from([0x3b]));
  // A first screen of 0 by 0 takes its size from the frames.
  return { sizes: sizes.filter(([w, h]) => w && h), bytes: Buffer.concat(out) };
}

const WALKERS = { png: walkPng, jpg: walkJpeg, webp: walkWebp, gif: walkGif };
const KIND_NAMES = { png: 'PNG', jpg: 'JPEG', webp: 'WebP', gif: 'GIF' };

// A picture ready to store, from bytes that may be anything. `removedLocation` says that the owner is
// to be told: a place was taken out, or might have been in something dropped unread, and no exact one
// is known to be left. With it, `townStays` says that a caption still names a town or a country, and
// `placeMayStay` that words we keep hold digits that may be coordinates.
export function prepareImage(buf, name = 'This picture') {
  const kind = imageKind(buf);
  if (!kind) throw new ApiError(400, `${name} is not a PNG, JPEG, WebP or GIF picture.`);
  if (buf.length > IMAGE_MAX_BYTES) {
    throw new ApiError(400, imageTooLarge(name, buf.length));
  }
  const said = report();
  let walked, removedLocation;
  try {
    walked = WALKERS[kind](buf, said);
    need(walked.sizes.length && walked.sizes.every(([w, h]) => w && h));
    removedLocation = !said.stays && (said.found || said.unread || heldPlace(said.gone));
  } catch (err) {
    if (!(err instanceof Damaged) && !(err instanceof RangeError)) throw err;
    throw new ApiError(400, `${name} cannot be read as a ${KIND_NAMES[kind]} picture: it is cut off or damaged. Save it again, then publish that copy.`);
  }
  // The largest of the canvas and every frame, which is what a decoder would set aside.
  const [width, height] = walked.sizes.reduce(([w, h], [a, b]) => [Math.max(w, a), Math.max(h, b)], [0, 0]);
  if (width * height > IMAGE_MAX_PIXELS) {
    throw new ApiError(400, `${name} is ${width} by ${height} pixels, more than 100 megapixels. Make it smaller, then publish that copy.`);
  }
  return {
    bytes: walked.bytes, kind, width, height, removedLocation, ...(said.turned && { turned: true }),
    ...(removedLocation && said.town && { townStays: true }), ...(removedLocation && said.typed && { placeMayStay: true }),
  };
}
