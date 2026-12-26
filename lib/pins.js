import { randomUUID } from 'node:crypto';
import { ApiError } from './errors.js';
import { artifactExpired } from './expiry.js';
import { imageKind } from './image.js';
import { recordSize } from './limits.js';
import { contentRevision, readSource, RevisionConflict } from './revision.js';
import { heldPinIds } from './undo.js';
import { readVersion, versionList } from './versions.js';

const types = new Set(['html', 'jsx', 'tsx', 'md', 'bpmn', 'pdf', 'image']);
const supported = type => {
  if (!types.has(type)) throw new ApiError(400, 'Only HTML, JSX, TSX, Markdown, BPMN, PDF and picture files can be pinned.', 'wrong_type');
};

// All backends skip versions/ on duplicate. History pruning only removes its own IDs.
export function pinKey(slug, pin) {
  if (!/^[a-f0-9-]{36}$/.test(pin.id) || !types.has(pin.type)) throw new Error('Invalid stored pin');
  return `${slug}/versions/pins/${pin.id}.${pin.type}`;
}

export function activePins(meta) {
  if (meta.disabled || meta.trashedAt || artifactExpired(meta) || !Array.isArray(meta.pins)) return [];
  return meta.pins.filter(pin => typeof pin?.expiresAt === 'string' && Date.parse(pin.expiresAt) > Date.now());
}

// A link whose date passed is remembered without its copy, so that whoever holds it is told it ended.
// A pin that was revoked or retired has no date and is never remembered.
const KEPT_ENDED = 20;
function noteEnded(meta, pins, fileLapsed) {
  const now = Date.now();
  for (const pin of pins) {
    if (typeof pin?.expiresAt !== 'string') continue;
    const own = Date.parse(pin.expiresAt);
    if (!(own <= now) && !fileLapsed) continue;
    const file = fileLapsed ? Date.parse(meta.expiresAt) : NaN;
    const end = new Date(Math.min(...[own, file].filter(Number.isFinite), now)).toISOString();
    const entry = { id: pin.id, end, createdAt: pin.createdAt, ...(pin.name && { name: pin.name }), ...(pin.feedback && { feedback: true }) };
    meta.endedPins = [...(meta.endedPins || []).filter((p) => p.id !== pin.id), entry].slice(-KEPT_ENDED);
  }
}

const OWNER_TOLD_MS = 30 * 86400000;

// The links that ended by their date in the last 30 days, newest first, for their owner. It reads
// the record only, whether or not their copies have been removed yet.
export function endedLinks(meta, now = Date.now()) {
  const read = { ...meta };
  noteEnded(read, Array.isArray(meta.pins) ? meta.pins : [], artifactExpired(meta));
  return (read.endedPins || []).filter((p) => now - Date.parse(p.end) < OWNER_TOLD_MS).sort((a, b) => (a.end < b.end ? 1 : -1));
}

// Whether the link of this pin ended because its date, or the file's, passed. A file that is turned
// off or in Trash says nothing, as before.
export function pinEnded(meta, id) {
  if (!meta || meta.disabled || meta.trashedAt) return false;
  const pin = (Array.isArray(meta.pins) ? meta.pins : []).find((p) => p?.id === id);
  if (typeof pin?.expiresAt === 'string' && (Date.parse(pin.expiresAt) <= Date.now() || artifactExpired(meta))) return true;
  return !!meta.endedPins?.some((p) => p.id === id);
}

// Keep the key until the delete succeeds. No expiry means pending or retired, never readable.
export function retirePins(meta) {
  noteEnded(meta, meta.pins || [], false);
  for (const pin of meta.pins || []) delete pin.expiresAt;
}

async function save(storage, meta) {
  await storage.put(`${meta.slug}/meta.json`, JSON.stringify(meta, null, 2), { contentType: 'application/json' });
}

// Called under the slug queue, including on restart. Repeated deletes are safe.
export async function cleanPins(storage, meta) {
  if (!meta.pins?.length) return;
  const open = new Set(activePins(meta));
  // Copies that an Undo can still bring back stay stored. They stay closed until it does.
  const held = heldPinIds(meta);
  const keep = meta.pins.filter((pin) => open.has(pin) || held.has(pin.id));
  if (keep.length === meta.pins.length) return;
  if (!meta.disabled && !meta.trashedAt) noteEnded(meta, meta.pins.filter((pin) => !keep.includes(pin)), artifactExpired(meta));
  for (const pin of meta.pins) {
    if (!keep.includes(pin)) await storage.delete(pinKey(meta.slug, pin));
  }
  meta.pins = keep;
  if (!meta.pins.length) delete meta.pins;
  await save(storage, meta);
  await storage.flush?.();
}

// Control characters and marks that turn the reading direction, none of which a name needs.
const UNSEEN = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/gu;

// A short name the owner gives a pinned copy, to tell the links apart. The reader never gets it.
export function pinName(value) {
  if (typeof value !== 'string') throw new ApiError(400, 'name must be a string');
  const name = value.replace(/\s+/g, ' ').replace(UNSEEN, '').trim();
  if ([...name].length > 40) throw new ApiError(400, 'Use up to 40 characters for the name.');
  return name;
}

// What a new link could be called. It counts every copy made, so an ended one keeps its number.
export const suggestedPinName = (meta) => `Round ${(meta.pinsMade ?? meta.pins?.length ?? 0) + 1}`;

export function pinExpiry(value, maxMs, now = Date.now()) {
  const end = value === undefined ? now + Math.min(maxMs, 7 * 86400000)
    : typeof value === 'string' ? Date.parse(value) : NaN;
  if (!(end > now)) throw new ApiError(400, 'Choose a future expiry date.');
  if (end > now + maxMs) throw new ApiError(400, `Pins can last up to ${maxMs / 86400000} days.`);
  return new Date(end).toISOString();
}

// `write` checks the room for the copy and its entry in the record, then runs the work.
export async function createPin(storage, meta, { expectedRevision, versionId, feedback, name: given }, expiresAt, write = (type, added, work) => work()) {
  supported(meta.type);
  const name = given === undefined ? '' : pinName(given);
  if (typeof expectedRevision !== 'string') throw new ApiError(400, 'expectedRevision is required');
  let type = meta.type;
  let savedAt = meta.updatedAt;
  let bytes = await readSource(storage, meta);
  if (!bytes) throw new ApiError(409, 'current source unavailable', 'source_missing');
  const current = contentRevision(type, bytes);
  if (current !== expectedRevision) throw new RevisionConflict(current);
  if (versionId !== undefined) {
    const version = versionList(meta).versions.find(v => v.id === versionId);
    if (!version) throw new ApiError(404, 'version not found');
    supported(version.type);
    ({ type, bytes } = await readVersion(storage, meta, versionId));
    savedAt = version.updatedAt;
  }
  const before = recordSize(meta);
  const pins = meta.pins ||= [];
  if (pins.length >= 10) throw new ApiError(409, 'This file has 10 pins. Revoke a pin first.', 'pin_limit');
  if (pins.reduce((sum, p) => sum + p.size, bytes.length) > 32 * 1024 * 1024) {
    throw new ApiError(409, 'Pins for this file would exceed 32 MiB. Revoke a pin first.', 'pin_limit');
  }
  const pin = {
    id: randomUUID(), type, title: meta.title, savedAt, createdAt: new Date().toISOString(), ...(name && { name }),
    size: bytes.length, revision: versionId === undefined ? current : contentRevision(type, bytes),
    ...(type === 'pdf' && { pdf: meta.pdf }),
    // Which kind the copy is, for its address and its name in a download.
    ...(type === 'image' && { image: { kind: imageKind(bytes), bytes: bytes.length }, ...(meta.alt && { alt: meta.alt }) }),
  };
  const pinsMade = (meta.pinsMade ?? pins.length) + 1;
  const record = recordSize({ ...meta, pinsMade, pins: [...pins, { ...pin, expiresAt, ...(feedback && { feedback }) }] }) - before;
  await write(type, { bytes: bytes.length, record }, async () => {
    // Record the key first so even a crash after the body write leaves a cleanup path.
    meta.pinsMade = pinsMade;
    pins.push(pin);
    await save(storage, meta);
    await storage.put(pinKey(meta.slug, pin), bytes, { contentType: 'application/octet-stream' });
    // A slow write can outlast a short expiry. The unfinished pin stays unreadable for cleanup.
    if (!(Date.parse(expiresAt) > Date.now())) throw new ApiError(409, 'The expiry passed before the pin was saved. Choose a later date.', 'expiry_passed');
    pin.expiresAt = expiresAt;
    if (feedback) pin.feedback = true;
    // Saved before the room is given back, or another upload could take it.
    await save(storage, meta);
  });
  await storage.flush?.();
  return pin;
}

// updatedAt is left alone, as with a project rename: the file did not change.
export async function commitPins(storage, meta) {
  await save(storage, meta);
  await storage.flush?.();
}
