import { randomUUID } from 'node:crypto';
import { ApiError } from './errors.js';
import { artifactExpired } from './expiry.js';
import { recordSize } from './limits.js';
import { contentRevision, readSource, RevisionConflict } from './revision.js';
import { readVersion, versionList } from './versions.js';

const types = new Set(['html', 'jsx', 'tsx', 'md', 'bpmn', 'pdf']);
const supported = type => {
  if (!types.has(type)) throw new ApiError(400, 'Only HTML, JSX, TSX, Markdown, BPMN and PDF files can be pinned.', 'wrong_type');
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

// Keep the key until the delete succeeds. No expiry means pending or retired, never readable.
export function retirePins(meta) {
  for (const pin of meta.pins || []) delete pin.expiresAt;
}

async function save(storage, meta) {
  await storage.put(`${meta.slug}/meta.json`, JSON.stringify(meta, null, 2), { contentType: 'application/json' });
}

// Called under the slug queue, including on restart. Repeated deletes are safe.
export async function cleanPins(storage, meta) {
  if (!meta.pins?.length) return;
  const keep = new Set(activePins(meta));
  if (keep.size === meta.pins.length) return;
  for (const pin of meta.pins) {
    if (!keep.has(pin)) await storage.delete(pinKey(meta.slug, pin));
  }
  meta.pins = [...keep];
  if (!meta.pins.length) delete meta.pins;
  await save(storage, meta);
  await storage.flush?.();
}

export function pinExpiry(value, maxMs, now = Date.now()) {
  const end = value === undefined ? now + Math.min(maxMs, 7 * 86400000)
    : typeof value === 'string' ? Date.parse(value) : NaN;
  if (!(end > now)) throw new ApiError(400, 'Choose a future expiry date.');
  if (end > now + maxMs) throw new ApiError(400, `Pins can last up to ${maxMs / 86400000} days.`);
  return new Date(end).toISOString();
}

// `write` checks the room for the copy and its entry in the record, then runs the work.
export async function createPin(storage, meta, { expectedRevision, versionId, feedback }, expiresAt, write = (type, added, work) => work()) {
  supported(meta.type);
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
    id: randomUUID(), type, title: meta.title, savedAt, createdAt: new Date().toISOString(),
    size: bytes.length, revision: versionId === undefined ? current : contentRevision(type, bytes),
    ...(type === 'pdf' && { pdf: meta.pdf }),
  };
  const record = recordSize({ ...meta, pins: [...pins, { ...pin, expiresAt, ...(feedback && { feedback }) }] }) - before;
  await write(type, { bytes: bytes.length, record }, async () => {
    // Record the key first so even a crash after the body write leaves a cleanup path.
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
