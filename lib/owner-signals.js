// What only the owner is told about a file: the answers they have not opened yet, and when the
// last private link that was handed out ends. Both live in meta.json as times and counts, never a
// link or its key. Writing them leaves updatedAt alone, so no revision and no ETag moves, and an
// older version of the app reads the record as before.

const DAY = 24 * 60 * 60 * 1000;
const LAST_DATE = Date.parse('9999-12-31T00:00:00.000Z'); // for a link that never ends

const later = (a, b) => (a > b ? a : b);
const newest = (list) => list.reduce((at, r) => later(at, r.createdAt), '');
// The name their senders typed, when all of these have the same one.
const oneName = (list) => (list.length && list.every((r) => r.name === list[0].name) ? list[0].name : undefined);

// The yes that still stands: the newest answer is a yes, and no request for changes about that same
// version is left unanswered. A later yes through the same link, by the same name or none, answers one.
export function standingYes(list) {
  const byTime = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const last = byTime.at(-1);
  if (last?.decision !== 'looks-good') return null;
  const open = (r, i) => r.decision === 'needs-changes' && r.revision === last.revision
    && !byTime.slice(i + 1).some((y) => y.decision === 'looks-good' && y.pinId === r.pinId && (!y.name || !r.name || y.name === r.name));
  return byTime.some(open) ? null : last;
}

// Call after the list of answers changed. `before` is the list as it was before a new answer. A
// record that has never been counted has read everything in it, so only what arrives now is new.
export function tallyAnswers(meta, list, before) {
  const was = meta.answers ?? (before && { seen: newest(before) });
  if (!was) return;
  if (!list.length) {
    delete meta.answers;
    return;
  }
  const seen = was.seen || '';
  const cheered = later(was.cheered || '', seen);
  const unread = list.filter((r) => r.createdAt > seen);
  const yes = unread.filter((r) => r.decision === 'looks-good');
  const fresh = yes.filter((r) => r.createdAt > cheered);
  // Who the owner would be told about: the new yes, or else whoever has not been read.
  const by = oneName(fresh.length ? fresh : unread);
  const newestUnread = newest(unread);
  const last = unread.find((r) => r.createdAt === newestUnread);
  const yesStands = standingYes(list);
  meta.answers = { seen, cheered, at: newest(list), unread: unread.length, yes: yes.length, fresh: fresh.length, ...(by && { by }), ...(last?.decision === 'needs-changes' && { no: true }),
    ...(yesStands && { stands: { savedAt: yesStands.savedAt, ...(yesStands.name && { by: yesStands.name }) } }) };
}

// `read`: the owner has opened the answers up to this time. `cheered`: the owner was told about
// the good ones up to this time. Neither goes back, or past the newest answer there is.
export function markAnswers(meta, list, { read, cheered }) {
  if (!meta.answers) return;
  const upTo = (value) => (value ? [new Date(value).toISOString(), newest(list)].sort()[0] : '');
  meta.answers.seen = later(meta.answers.seen || '', upTo(read));
  meta.answers.cheered = later(meta.answers.cheered || '', upTo(cheered));
  tallyAnswers(meta, list);
}

// `grant` names who the links of the file are good for now. When the links are made new or the
// access changes it moves on, and the end stored for the old ones stops counting.
// Returns whether the record changed: a copy that moves the end by less than a day changes nothing.
export function noteLinkEnd(meta, grant, end, now = Date.now()) {
  if (meta.visibility !== 'private') return false;
  const at = Math.min(end, LAST_DATE);
  const was = meta.linkEnd?.of === grant ? Date.parse(meta.linkEnd.at) : 0;
  if (!(at > was) || (was > now && at - was < DAY)) return false;
  meta.linkEnd = { at: new Date(at).toISOString(), of: grant };
  return true;
}

export function ownerSignals(meta, grant) {
  const { unread, yes, fresh, at, by, no, stands } = meta.answers ?? {};
  return {
    ...(stands && { yes: stands }),
    ...(unread && { answers: { unread, yes, fresh, at, ...(by && { by }), ...(no && { no }) } }),
    ...(meta.visibility === 'private' && meta.linkEnd?.of === grant && { linkEndsAt: meta.linkEnd.at }),
  };
}
