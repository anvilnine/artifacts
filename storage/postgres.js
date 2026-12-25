// PostgreSQL backend. Stores every object as a row in one table; blobs live in a `bytea`
// column. Popular on managed-Postgres PaaS (Railway, Render, Fly, Supabase, Neon) where a
// durable database is one click away — and, being an external server, it survives a fresh
// container with no local disk, like s3 and git.
//
// All queries are parameterized; prefix operations use range predicates rather than LIKE, so
// a key is never interpreted as a LIKE pattern.

import { makeSqlStore, slugFromMetaKey } from './sqlstore.js';

export async function create() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('storage backend "postgres" requires DATABASE_URL');
  }

  const { default: pg } = await import('pg');
  const ssl =
    process.env.PGSSLMODE === 'disable' || /\bsslmode=disable\b/.test(connectionString)
      ? false
      : { rejectUnauthorized: false };
  const pool = new pg.Pool({ connectionString, ssl, max: Number(process.env.PG_POOL_MAX || 8) });

  const q = (text, params) => pool.query(text, params);

  const driver = {
    kind: 'postgres',

    async get(key) {
      const { rows } = await q('SELECT data FROM artifacts WHERE key = $1', [key]);
      return rows.length ? Buffer.from(rows[0].data) : null;
    },

    async size(key) {
      const { rows } = await q('SELECT length(data) AS n FROM artifacts WHERE key = $1', [key]);
      return rows.length ? Number(rows[0].n) : null;
    },

    async fingerprint(key) {
      const { rows } = await q("SELECT length(data) AS size, encode(sha256(data), 'hex') AS fingerprint FROM artifacts WHERE key = $1", [key]);
      return rows[0] || null;
    },

    async put(key, buf, contentType, onlyIf) {
      if (onlyIf) {
        const { rowCount } = onlyIf === 'new'
          ? await q('INSERT INTO artifacts (key, data, content_type) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING', [key, buf, contentType ?? null])
          : await q("UPDATE artifacts SET data = $2, content_type = $3 WHERE key = $1 AND encode(sha256(data), 'hex') = $4", [key, buf, contentType ?? null, onlyIf]);
        return rowCount > 0;
      }
      await q(
        'INSERT INTO artifacts (key, data, content_type) VALUES ($1, $2, $3) ' +
          'ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, content_type = EXCLUDED.content_type',
        [key, buf, contentType ?? null],
      );
    },

    async inventory() {
      // A change creates a new row version, even for two edits of the same size.
      const { rows } = await q("SELECT key, length(data) AS size, xmin::text || ':' || ctid::text AS stamp FROM artifacts WHERE key NOT LIKE '%/site%/%'");
      return rows;
    },

    async listMetas(keys) {
      const { rows } = keys
        ? await q('SELECT key, data FROM artifacts WHERE key = ANY($1::text[])', [keys])
        : await q("SELECT key, data FROM artifacts WHERE key LIKE '%/meta.json'");
      const out = [];
      for (const row of rows) {
        const slug = slugFromMetaKey(row.key);
        if (slug) out.push({ slug, buffer: Buffer.from(row.data) });
      }
      return out;
    },

    async listKeys(folder) {
      const { rows } = await q(
        'SELECT key FROM artifacts WHERE key COLLATE "C" >= $1 AND key COLLATE "C" < $2',
        [`${folder}/`, `${folder}0`],
      );
      return rows.map((row) => row.key);
    },

    async move(oldSlug, newSlug, record) {
      // Range predicates: all keys under `slug/` satisfy `slug/` <= key < `slug0`.
      // COLLATE "C" forces byte ordering — the `/` (0x2F) < `0` (0x30) boundary this
      // relies on only holds under byte order; a locale-aware DB collation (e.g.
      // en_US.utf8, common in managed Postgres) reorders punctuation and can drop
      // `slug/meta.json` out of the range, leaving the source rows behind on rename.
      const params = [newSlug, oldSlug.length + 1, `${oldSlug}/`, `${oldSlug}0`];
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Rows that a stopped write left at the new name would stop the rename. Only the ones it writes
        // over go, as in a publish, and none while a record holds the name: then the rename fails.
        await client.query(
          'DELETE FROM artifacts WHERE key IN ' +
            '(SELECT $1 || substr(key, $2) FROM artifacts WHERE key COLLATE "C" >= $3 AND key COLLATE "C" < $4) ' +
            'AND NOT EXISTS (SELECT 1 FROM artifacts WHERE key = $5)',
          [...params, `${newSlug}/meta.json`],
        );
        await client.query(
          'UPDATE artifacts SET key = $1 || substr(key, $2) WHERE key COLLATE "C" >= $3 AND key COLLATE "C" < $4',
          params,
        );
        if (record) await client.query('UPDATE artifacts SET data = $1 WHERE key = $2', [Buffer.from(record), `${newSlug}/meta.json`]);
        await client.query('COMMIT');
        client.release();
        return Boolean(record);
      } catch (err) {
        await client.query('ROLLBACK').then(() => client.release(), (broken) => client.release(broken));
        throw err;
      }
    },

    async copySlug(srcSlug, dstSlug) {
      // Copy content rows under src/ to dst/, rewriting the slug prefix; skip src/meta.json
      // so the caller writes the copy's meta last (the commit marker).
      await q(
        'INSERT INTO artifacts (key, data, content_type) ' +
          'SELECT $1 || substr(key, $2), data, content_type FROM artifacts ' +
          'WHERE key COLLATE "C" >= $3 AND key COLLATE "C" < $4 AND key <> $5 ' +
          "AND substr(key, $2, 10) <> '/versions/' " +
          'ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, content_type = EXCLUDED.content_type',
        [dstSlug, srcSlug.length + 1, `${srcSlug}/`, `${srcSlug}0`, `${srcSlug}/meta.json`],
      );
    },

    async delete(key) {
      // Equality, not a range, so no collation question: this drops one object, and a row that
      // is not there is a no-op.
      await q('DELETE FROM artifacts WHERE key = $1', [key]);
    },

    async deleteSlug(slug) {
      await q('DELETE FROM artifacts WHERE key COLLATE "C" >= $1 AND key COLLATE "C" < $2', [`${slug}/`, `${slug}0`]);
    },

    async init() {
      // Create the table and confirm connectivity — fail fast at boot if either is impossible.
      await q(
        'CREATE TABLE IF NOT EXISTS artifacts (key TEXT PRIMARY KEY, data BYTEA NOT NULL, content_type TEXT)',
      );
    },

    async close() {
      await pool.end();
    },
  };

  return makeSqlStore(driver);
}
