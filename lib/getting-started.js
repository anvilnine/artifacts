const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MONTH = 30 * DAY;
// A server that is already this old when it first knows the line never says it.
const TOO_OLD = 60 * DAY;
const PAGE_TYPES = new Set(['html', 'jsx', 'tsx', 'md', 'zip']);
const START_KEY = 'start.json';
// One-time moments of the first run. A mark is only ever added, so each plays once on every device.
export const START_MARKS = ['door', 'first', 'tried', 'sender', 'message', 'month'];

export function createStartStore(storage, now = Date.now) {
  let pending = Promise.resolve();
  return function readStart({ visit = false, hidden, seen: mark, month } = {}) {
    const run = pending.then(async () => {
      const buffer = await storage.getBuffer(START_KEY);
      const saved = buffer ? JSON.parse(buffer.toString('utf8')) : {};
      const state = {
        hidden: hidden ?? (saved.hidden === true),
        lastVisitAt: saved.lastVisitAt ?? null,
        previousVisitAt: saved.previousVisitAt ?? null,
        seen: START_MARKS.filter((name) => name === mark || saved.seen?.includes(name)),
        // Kept for the server: whether the line about the first month can come, and on which visit.
        ...((saved.month || month) && { month: { ...saved.month, ...month } }),
      };
      const stamp = now();
      const newVisit = visit && (!state.lastVisitAt || stamp - Date.parse(state.lastVisitAt) >= HOUR);
      if (newVisit) {
        state.previousVisitAt = state.lastVisitAt;
        state.lastVisitAt = new Date(stamp).toISOString();
      }
      const marked = mark !== undefined && !saved.seen?.includes(mark);
      const noted = JSON.stringify(state.month) !== JSON.stringify(saved.month);
      if (newVisit || marked || noted || (hidden !== undefined && hidden !== (saved.hidden === true))) {
        await storage.put(START_KEY, JSON.stringify(state), { contentType: 'application/json' });
        await storage.flush?.();
      }
      return state;
    });
    pending = run.catch(() => {});
    return run;
  };
}

// ---- "Your first month" ----

// Whether the server was already old, by the oldest thing on it, when it first looked.
export const tooOld = (dates, now = Date.now()) => dates.some((date) => Date.parse(date) < now - TOO_OLD);

// The days the line counts, when this visit is the one that says it: the first one a month or more
// after the first file. `records` are the stored records, also those in Trash.
export function monthDue(records, { month, lastVisitAt, seen }) {
  if (month?.never !== false || seen.includes('month')) return null;
  const made = records.map((record) => Date.parse(record.createdAt)).filter(Number.isFinite);
  if (!made.length) return null;
  const from = Math.min(...made);
  const to = from + MONTH;
  if (!(Date.parse(lastVisitAt) >= to) || (month.visit && month.visit !== lastVisitAt)) return null;
  return { from, to };
}

// What happened in those days. `pages` says that every file of them is a page.
export function monthCounts(records, answers, { from, to }) {
  const within = ({ createdAt }) => Date.parse(createdAt) >= from && Date.parse(createdAt) <= to;
  const files = records.filter(within);
  const said = answers.filter(within);
  return {
    files: files.length,
    pages: files.every((file) => PAGE_TYPES.has(file.type)),
    answers: said.length,
    yes: said.filter((answer) => answer.decision === 'looks-good').length,
  };
}
