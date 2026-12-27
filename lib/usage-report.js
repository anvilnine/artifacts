// Counts of what this server holds, and the daily report an admin can turn on.
//
// The counts never leave the server on their own. A report goes out only after an admin turns it on
// in the dashboard and only when USAGE_REPORT_URL names an address. It holds the fields built in
// measure() below and nothing else: no titles, slugs, URLs, project names, keys or people. The
// receiver refuses a report with any field it does not know, so add a field on both sides.
//
// Each replica reports a minute after it starts and then every 24 hours. Reports of one store carry
// the same ID, so the receiver can put them together.

import crypto from 'node:crypto';

import { SOURCE_EXT, sourceKey } from './artifact-files.js';
import { ApiError, clientFacingError } from './errors.js';

// A reserved root key next to config.json. Written only when an admin changes the setting.
const USAGE_KEY = 'usage.json';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const HEADS_AT_ONCE = 8;
const UNCOUNTED = 'the files could not be counted';
const SIZE_LIMITS = [['under100KB', 100e3], ['under1MB', 1e6], ['under10MB', 10e6], ['under50MB', 50e6], ['over50MB', Infinity]];

export function parseReportUrl(value) {
  const raw = (value || '').trim();
  if (!raw) return null;
  const url = URL.canParse(raw) ? new URL(raw) : null;
  const local = url?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !local) || url.username || url.password) {
    throw new Error('USAGE_REPORT_URL must be an https address with no user name or password in it');
  }
  return url.href;
}

// Which kind of failure a refused publish was, or null for one that is not worth counting.
export function failureKind(err) {
  const answer = clientFacingError(err);
  if (!answer) return 'server';
  if (answer.status === 404) return null;
  if (answer.status === 503) return 'storage';
  if (answer.status === 409) return 'conflict';
  if (answer.status === 413 || /too large|exceeds/i.test(answer.message)) return 'tooLarge';
  return 'invalid';
}

export function createUsage({ storage, listMetas, snapshot, recordsWithSizes, version, backend, reportUrl, send = fetch, now = Date.now }) {
  const failures = new Map(); // hour number -> { kind: count }, for the last 24 hours in this process
  const sizes = new Map(); // slug -> { stamp, size }, so a daily count does not ask for every object again
  const last = { sentAt: null, error: null };

  const stampOf = meta => `${meta.type}|${meta.updatedAt}`;

  // A zip site is many objects, so its size is written into its record at publish time, with the
  // upload it belongs to. A site published before that has none and counts as unmeasured. So does
  // one replaced by an older version, which copies the size it finds.
  async function sizeOf(meta, row, stats) {
    if (meta.type === 'zip') return Number.isSafeInteger(meta.bytes) && (meta.bytesOf ?? meta.siteId) === meta.siteId ? meta.bytes : null;
    const key = sourceKey(meta);
    if (!key) return null;
    if (storage.statSizes && stats) return stats.get(key) ?? null;
    const stamp = stampOf(meta);
    const cached = sizes.get(meta.slug);
    if (!row?.sizes && cached?.stamp === stamp) return cached.size;
    // A missing source in a fresh listing needs a HEAD, even when we knew its size before.
    const size = row?.sizes?.get(key) ?? stats?.get(key) ?? (await storage.head(key).catch(() => null))?.size ?? null;
    if (size === null) sizes.delete(meta.slug);
    else sizes.set(meta.slug, { stamp, size });
    return size;
  }

  async function measure(counted) {
    const stored = counted ? counted.stored : await recordsWithSizes?.();
    const metas = await listMetas(stored);
    let stats, rows;
    if (!counted && storage.statSizes) stats = await storage.statSizes(metas.map(sourceKey).filter(Boolean));
    if (!counted && storage.listSourceSizes && stored) {
      rows = new Map(stored.map(row => [row.slug, row]));
      const missing = new Set();
      for (const meta of metas) {
        if (rows.get(meta.slug)?.sizes || sizes.get(meta.slug)?.stamp === stampOf(meta)) continue;
        const key = sourceKey(meta);
        if (key) missing.add(key);
      }
      // A few HEADs fit in one round. A full listing would visit every version and preview.
      if (missing.size > HEADS_AT_ONCE && missing.size > metas.length / 2) {
        stats = await storage.listSourceSizes(missing).catch(() => null);
      }
    }
    const live = new Set(metas.map((meta) => meta.slug));
    for (const slug of sizes.keys()) if (!live.has(slug)) sizes.delete(slug);

    const counts = {
      schema: 1,
      installation: null,
      version: /^\d+\.\d+\.\d+/.exec(version)[0],
      storage: backend,
      artifacts: metas.length,
      publishedLast24h: metas.filter((meta) => Date.parse(meta.createdAt) > now() - DAY).length,
      types: {},
      bytes: 0,
      unmeasured: 0,
      sizes: {},
      failures: {},
    };
    const bump = (object, key, by = 1) => { object[key] = (object[key] ?? 0) + by; };
    // meta.json can be edited by hand, so a type this build does not know is never repeated.
    for (const { type } of metas) bump(counts.types, type === 'zip' || Object.hasOwn(SOURCE_EXT, type) ? type : 'other');
    const queue = metas.values();
    await Promise.all(Array.from({ length: HEADS_AT_ONCE }, async () => {
      for (const meta of queue) {
        const size = counted?.sources.has(meta.slug) ? counted.sources.get(meta.slug) : await sizeOf(meta, rows?.get(meta.slug), stats);
        if (size === null) counts.unmeasured += 1;
        else {
          counts.bytes += size;
          bump(counts.sizes, SIZE_LIMITS.find(([, limit]) => size < limit)[0]);
        }
      }
    }));
    for (const [hour, kinds] of failures) {
      if (hour <= Math.floor((now() - DAY) / HOUR)) failures.delete(hour);
      else for (const [kind, n] of Object.entries(kinds)) bump(counts.failures, kind, n);
    }
    return counts;
  }

  // Read from the store each time, so every replica follows a change made on another one.
  async function setting() {
    const buf = await storage.getBuffer(USAGE_KEY);
    try {
      const saved = JSON.parse(buf.toString('utf8'));
      if (saved.enabled === true && typeof saved.installation === 'string') return saved;
    } catch {
      // Missing or unreadable means nobody turned reporting on.
    }
    return { enabled: false, installation: null };
  }

  async function report(detail) {
    const counted = await snapshot?.(detail);
    const counts = await measure(counted);
    return { counts, room: counted?.room ?? null };
  }

  async function sendReport() {
    if (!reportUrl || !(await setting()).enabled) return;
    try {
      const { counts } = await report(false).catch(() => { throw new Error(UNCOUNTED); });
      // Counting can take a while. An admin may have turned reports off meanwhile.
      const { enabled, installation } = await setting();
      if (!enabled) return;
      const res = await send(reportUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Dropkiln' },
        body: JSON.stringify({ ...counts, installation }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`the report address answered ${res.status}`);
      last.sentAt = new Date(now()).toISOString();
      last.error = null;
    } catch (err) {
      last.error = err.message === UNCOUNTED || /answered \d+$/.test(err.message) ? err.message : 'the report address could not be reached';
      console.warn(`usage report not sent: ${last.error}`);
    }
  }

  return {
    sendReport,

    failed(err) {
      const kind = failureKind(err);
      if (!kind) return;
      const hour = Math.floor(now() / HOUR);
      if (!failures.has(hour)) failures.set(hour, {});
      failures.get(hour)[kind] = (failures.get(hour)[kind] ?? 0) + 1;
      for (const old of failures.keys()) if (old <= hour - 24) failures.delete(old);
    },

    // `report` is null when the files cannot be counted and `partly` is set.
    async status({ partly = false } = {}) {
      const result = await report(true).catch((err) => { if (partly) return null; throw err; });
      // Show the switch and installation from the same read, after a possibly long count.
      const { enabled, installation } = await setting();
      const counts = result && { ...result.counts, installation };
      return { report: counts, limits: result?.room ?? null, reporting: { available: Boolean(reportUrl), enabled, url: reportUrl, lastSentAt: last.sentAt, lastError: last.error } };
    },

    async setEnabled(enabled) {
      if (typeof enabled !== 'boolean') throw new ApiError(400, 'enabled must be a boolean');
      if (enabled && !reportUrl) throw new ApiError(400, 'this server has no report address: set USAGE_REPORT_URL and restart it');
      if (enabled === (await setting()).enabled) return;
      // Turning it off forgets the ID, so a later start cannot be tied to earlier reports.
      const saved = enabled ? { enabled, installation: crypto.randomUUID() } : { enabled };
      await storage.put(USAGE_KEY, JSON.stringify(saved, null, 2), { contentType: 'application/json' });
      await storage.flush?.();
      last.sentAt = null;
      last.error = null;
      if (enabled) await sendReport();
    },

    // First report a minute after boot, then every 24 hours.
    start() {
      if (!reportUrl) return;
      const run = async () => {
        try {
          await sendReport();
        } catch (err) {
          console.error('usage report failed', err);
        }
        setTimeout(run, DAY).unref();
      };
      setTimeout(run, 60_000).unref();
    },
  };
}
