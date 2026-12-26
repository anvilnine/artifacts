// When the content a file holds now arrived, apart from `updatedAt`, which every change moves.
//
// The record keeps the time and the `updatedAt` it belongs to. A server from before this field
// (1.9.2) copies it along unchanged when it writes, but moves `updatedAt`, so the pair no longer
// matches and the value is not believed. Without a value to believe, the answer is `updatedAt`: too
// late after a change of settings on an older version, and never too early.
const stamped = (meta) => Boolean(meta.contentStamp) && meta.contentStamp.seen === meta.updatedAt;

export const contentUpdatedAt = (meta) => (stamped(meta) ? meta.contentStamp.at : meta.updatedAt);

// Call after a write that put new content there, once `updatedAt` is set.
export function newContent(meta) {
  meta.contentStamp = { at: meta.updatedAt, seen: meta.updatedAt };
}

// Call for a write that leaves the content alone, instead of setting `updatedAt` by hand.
export function newSettings(meta, updatedAt) {
  const at = contentUpdatedAt(meta);
  meta.updatedAt = updatedAt;
  meta.contentStamp = { at, seen: updatedAt };
}

// Why the content there now cannot be shown, or undefined. Kept with the time of the content it is
// about, so it never outlives it.
export const contentProblem = (meta) => (stamped(meta) && meta.broken?.at === meta.contentStamp.at ? meta.broken.problem : undefined);
