const HOUR = 60 * 60 * 1000;
const START_KEY = 'start.json';

export function createStartStore(storage, now = Date.now) {
  let pending = Promise.resolve();
  return function readStart({ visit = false, hidden } = {}) {
    const run = pending.then(async () => {
      const buffer = await storage.getBuffer(START_KEY);
      const saved = buffer ? JSON.parse(buffer.toString('utf8')) : {};
      const state = {
        hidden: hidden ?? (saved.hidden === true),
        lastVisitAt: saved.lastVisitAt ?? null,
        previousVisitAt: saved.previousVisitAt ?? null,
      };
      const stamp = now();
      const newVisit = visit && (!state.lastVisitAt || stamp - Date.parse(state.lastVisitAt) >= HOUR);
      if (newVisit) {
        state.previousVisitAt = state.lastVisitAt;
        state.lastVisitAt = new Date(stamp).toISOString();
      }
      if (newVisit || (hidden !== undefined && hidden !== (saved.hidden === true))) {
        await storage.put(START_KEY, JSON.stringify(state), { contentType: 'application/json' });
        await storage.flush?.();
      }
      return state;
    });
    pending = run.catch(() => {});
    return run;
  };
}
