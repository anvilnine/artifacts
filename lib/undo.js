// Taking back a move to Trash, or a file turned off, within ten minutes.
//
// The stored record always says what the press ends: pins without an expiry, and for Trash a new
// link epoch. So every reader keeps them closed, also a server that knows nothing of this file.
// `held` only says how to put them back. It is tied to the record's updatedAt, so a write by
// anything that does not carry it over ends it.

import { artifactExpired } from './expiry.js';
import { activePins } from './pins.js';

export const UNDO_MS = 10 * 60 * 1000;

// `kind` is 'trash' or 'off'. Null once the time is over, or after a write that did not carry it.
export function heldBack(meta, kind, now = Date.now()) {
  const hold = meta?.held?.[kind];
  if (!hold || typeof hold.at !== 'string' || hold.stamp !== meta.updatedAt) return null;
  return now < Date.parse(hold.at) + UNDO_MS ? hold : null;
}

export const undoUntil = (hold) => new Date(Date.parse(hold.at) + UNDO_MS).toISOString();

// The open pinned copies and their ends. Read before the record is turned off or trashed.
export const openPins = (meta) => Object.fromEntries(activePins(meta).map((pin) => [pin.id, pin.expiresAt]));

export const heldCount = (hold) => Object.keys(hold?.pins || {}).length;

// Ids whose stored bytes must stay while they can still come back.
export function heldPinIds(meta, now = Date.now()) {
  return new Set(['trash', 'off'].flatMap((kind) => Object.keys(heldBack(meta, kind, now)?.pins || {})));
}

export function putBackPins(meta, hold) {
  let count = 0;
  if (artifactExpired(meta)) return count;
  for (const pin of meta.pins || []) {
    const end = Object.hasOwn(hold.pins || {}, pin.id) ? hold.pins[pin.id] : undefined;
    if (typeof end !== 'string' || !(Date.parse(end) > Date.now())) continue;
    pin.expiresAt = end;
    count++;
  }
  return count;
}

export function setHeld(meta, kind, value) {
  const held = { ...meta.held, [kind]: value };
  if (value === undefined) delete held[kind];
  if (Object.keys(held).length) meta.held = held;
  else delete meta.held;
}

// Call after a write has set the new updatedAt, with the one the record had before. What was still
// held then stays held. Anything older is dropped.
export function carryHeld(meta, before) {
  for (const kind of Object.keys(meta.held || {})) {
    const hold = heldBack({ ...meta, updatedAt: before }, kind);
    setHeld(meta, kind, hold ? { ...hold, stamp: meta.updatedAt } : undefined);
  }
}
