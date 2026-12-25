const HOUR = 60 * 60 * 1000;
const START_KEY = 'start.json';
// One-time moments of the first run. A mark is only ever added, so each plays once on every device.
export const START_MARKS = ['door', 'first', 'tried', 'sender', 'message'];

export function createStartStore(storage, now = Date.now) {
  let pending = Promise.resolve();
  return function readStart({ visit = false, hidden, seen: mark } = {}) {
    const run = pending.then(async () => {
      const buffer = await storage.getBuffer(START_KEY);
      const saved = buffer ? JSON.parse(buffer.toString('utf8')) : {};
      const state = {
        hidden: hidden ?? (saved.hidden === true),
        lastVisitAt: saved.lastVisitAt ?? null,
        previousVisitAt: saved.previousVisitAt ?? null,
        seen: START_MARKS.filter((name) => name === mark || saved.seen?.includes(name)),
      };
      const stamp = now();
      const newVisit = visit && (!state.lastVisitAt || stamp - Date.parse(state.lastVisitAt) >= HOUR);
      if (newVisit) {
        state.previousVisitAt = state.lastVisitAt;
        state.lastVisitAt = new Date(stamp).toISOString();
      }
      const marked = mark !== undefined && !saved.seen?.includes(mark);
      if (newVisit || marked || (hidden !== undefined && hidden !== (saved.hidden === true))) {
        await storage.put(START_KEY, JSON.stringify(state), { contentType: 'application/json' });
        await storage.flush?.();
      }
      return state;
    });
    pending = run.catch(() => {});
    return run;
  };
}
