// Shared core for the SQL-backed stores (sqlite, postgres). Both keep every object as a row
// in one table `artifacts(key, data, content_type)`, keyed by `<slug>/<relpath>`. A driver
// supplies the data operations listed below; this module wraps them with the key guard and the
// stream shape the serving layer expects.
//
// Note [streaming]: unlike local/s3, SQL rows are read whole — get() buffers the entire object
// in memory (there is no partial-row streaming), so these backends rely on the upload size
// caps rather than true streaming. Fine for artifacts, which are bounded (10 MB JSON / 100 MB
// unzipped), but worth knowing.
//
// Note [atomicity]: because writes are single SQL statements, put, move and delete are atomic
// here: no partial-namespace states and no half-written row, so two writers to one key cannot
// leave bytes from both. The local backend builds that with a temp file plus rename. These
// stores get it from the driver.

import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import { assertSafeKey } from './index.js';
import { checkRecord, reuseRecord } from './read-many.js';

function toBuffer(data) {
  return typeof data === 'string' ? Buffer.from(data) : Buffer.from(data);
}

function hashBytes(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

// driver: {
//   kind,
//   get(key)         -> Promise<Buffer|null>
//   size(key)        -> Promise<number|null>
//   fingerprint?(key) -> Promise<{ size, fingerprint }|null>
//   put(key, buf, contentType, onlyIf?) -> Promise<boolean|void>   (upsert; onlyIf: see storage/index.js)
//   inventory()      -> Promise<[{key, size, stamp}]>  record versions and lengths outside ZIP folders
//   listMetas(keys?) -> Promise<[{slug, buffer}]>
//   listKeys(folder) -> Promise<[key]>
//   move(oldSlug, newSlug, record?) -> Promise<true|void>   (true: stored `record` as the new meta.json in the same step)
//   copySlug(srcSlug, dstSlug) -> Promise<void>
//   delete(key)      -> Promise<void>
//   deleteSlug(slug) -> Promise<void>
//   init()           -> Promise<void>             (create table + connectivity probe)
//   close?()         -> Promise<void>
// }
export function makeSqlStore(driver) {
  return {
    kind: driver.kind,
    streams: false,

    async getBuffer(key) {
      assertSafeKey(key);
      return driver.get(key);
    },

    async head(key, { fingerprint = false } = {}) {
      assertSafeKey(key);
      if (fingerprint) {
        if (driver.fingerprint) return driver.fingerprint(key);
        const buf = await driver.get(key);
        return buf ? { size: buf.length, fingerprint: hashBytes(buf) } : null;
      }
      const size = await driver.size(key);
      return size == null ? null : { size };
    },

    async get(key, { range, ifMatch } = {}) {
      assertSafeKey(key);
      const buf = await driver.get(key);
      if (!buf) return null;
      const fingerprint = hashBytes(buf);
      if (ifMatch !== undefined && ifMatch !== fingerprint) return { changed: true };
      const body = range ? buf.subarray(range.start, range.end + 1) : buf;
      return { stream: Readable.from(body), size: buf.length, fingerprint };
    },

    async put(key, data, { contentType, onlyIf } = {}) {
      assertSafeKey(key);
      const buf = toBuffer(data);
      const stored = await driver.put(key, buf, contentType, onlyIf);
      return onlyIf && stored ? hashBytes(buf) : stored;
    },

    async listMetas({ previous } = {}) {
      if (!previous) return driver.listMetas();
      // One query for lengths avoids a round trip per source. The second query
      // brings back only records whose version changed since the last count.
      const rows = new Map();
      for (const { key, size, stamp } of await driver.inventory()) {
        const slug = key.split('/', 1)[0];
        if (!rows.has(slug)) rows.set(slug, { slug, sizes: new Map() });
        const row = rows.get(slug);
        row.sizes.set(key, size);
        if (slugFromMetaKey(key)) row.stamp = stamp;
      }
      const needed = [];
      const records = [];
      for (const row of rows.values()) {
        const key = `${row.slug}/meta.json`;
        if (!row.sizes.has(key)) continue;
        const record = reuseRecord(row, previous.get(row.slug));
        if (!record.buffer) needed.push(key);
        records.push(record);
      }
      if (needed.length) {
        for (const { slug, buffer } of await driver.listMetas(needed)) rows.get(slug).buffer = buffer;
      }
      return records.map(row => checkRecord(row, row.sizes.get(`${row.slug}/meta.json`)));
    },

    async listKeys(folder) {
      assertSafeKey(folder);
      return driver.listKeys(folder);
    },

    async move(oldSlug, newSlug, record) {
      assertSafeKey(oldSlug);
      assertSafeKey(newSlug);
      return driver.move(oldSlug, newSlug, record);
    },

    async copySlug(srcSlug, dstSlug) {
      assertSafeKey(srcSlug);
      assertSafeKey(dstSlug);
      await driver.copySlug(srcSlug, dstSlug);
    },

    async delete(key) {
      assertSafeKey(key);
      await driver.delete(key);
    },

    async deleteSlug(slug) {
      assertSafeKey(slug);
      await driver.deleteSlug(slug);
    },

    init: () => driver.init(),
  };
}

// A meta.json object is exactly `<slug>/meta.json` — one slash, slug has no slash. Given a
// full key, return the slug, or null if it isn't a top-level meta key.
export function slugFromMetaKey(key) {
  const suffix = '/meta.json';
  if (!key.endsWith(suffix)) return null;
  const slug = key.slice(0, -suffix.length);
  return slug.includes('/') ? null : slug;
}
