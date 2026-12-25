// S3-compatible object-storage backend. Works against AWS S3 and any S3-compatible
// provider (Cloudflare R2, Backblaze B2, MinIO, DigitalOcean Spaces, Wasabi, GCS via S3
// interop). Uses aws4fetch — a tiny SigV4 request signer — over the heavyweight AWS SDK.
//
// Security notes:
//  - The bucket MUST be private. Objects are only ever served back through the app, so the
//    hardening headers / CSP / noindex / expiry / disable checks all apply. A public bucket
//    (or a browser-facing CDN/presigned URL) would bypass every one of them. See docs.
//  - Key encoding is owned here, once: each path segment is percent-encoded (RFC 3986) and
//    handed to aws4fetch, whose s3 mode re-derives the same canonical form for signing — so
//    the transmitted path is single-encoded and put/get always resolve the same object.
//  - Content-Type is decided by the app from the key (see server.js); this backend never
//    trusts or forwards the object's stored content-type or any x-amz-* header.

import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';

import { AwsClient } from 'aws4fetch';

import { assertSafeKey, STORAGE_TIMEOUT_MS } from './index.js';

// Mirror of server.js SLUG_RE — used to skip anything in a bucket that is not an artifact
// namespace (e.g. the boot-probe prefix, or unrelated objects sharing the bucket).
const SLUG_LIKE = /^[a-z0-9][a-z0-9-]{2,63}$/;

// Percent-encode one path segment. encodeURIComponent leaves !'()* unescaped but SigV4
// wants them escaped; add them so our encoding matches aws4fetch's canonical form exactly.
function encodeSegment(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function encodeKey(key) {
  return key.split('/').map(encodeSegment).join('/');
}

function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function requireEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`storage backend "s3" requires ${name}`);
  return v;
}

// A normalized key prefix inside the bucket: no leading slash, no . / .. segments, exactly
// one trailing slash (or empty). Validated at boot so put and get stay symmetric.
function normalizePrefix(raw) {
  if (!raw) return '';
  if (raw.startsWith('/')) throw new Error('S3_PREFIX must not start with "/"');
  let p = raw.replace(/\/+/g, '/').replace(/^\//, '');
  for (const seg of p.split('/')) {
    if (seg === '.' || seg === '..') throw new Error('S3_PREFIX must not contain "." or ".." segments');
  }
  if (!p.endsWith('/')) p += '/';
  return p;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Run a fetch with a deadline on the response headers only. The serve path reads objects through
// get(), outside the write queue, so an endpoint that accepted the connection and then went
// quiet held a viewer's request open for the life of the process. Once the headers are in, the
// timer is cleared and the body streams for as long as the reader takes. `start` is handed the
// signal and returns the fetch promise. A timeout rejects with the same TimeoutError
// AbortSignal.timeout raises, so callers see one error shape for every stalled call.
export async function headersWithin(ms, start) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  }, ms);
  try {
    return await start(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

export async function create() {
  const endpoint = requireEnv('S3_ENDPOINT').replace(/\/+$/, '');
  const bucket = requireEnv('S3_BUCKET');
  const accessKeyId = requireEnv('S3_ACCESS_KEY_ID');
  const secretAccessKey = requireEnv('S3_SECRET_ACCESS_KEY');
  const region = process.env.S3_REGION || 'us-east-1';
  const prefix = normalizePrefix(process.env.S3_PREFIX || '');

  const client = new AwsClient({ accessKeyId, secretAccessKey, region, service: 's3' });

  function objectUrl(key) {
    assertSafeKey(key);
    return `${endpoint}/${bucket}/${encodeKey(prefix + key)}`;
  }

  // Every signed call gets a deadline. aws4fetch hands its init through to fetch, so an
  // AbortSignal is all it takes. Without one a stalled endpoint held the request open for the
  // life of the process, and a stalled write took the slug's whole write queue with it: every
  // later PATCH, PUT, DELETE and duplicate on that slug parked behind it while reads kept
  // working, so the artifact looked healthy and could not be managed.
  //
  // get() is the one call this does not wrap. Its body is piped straight to the viewer, so a
  // slow reader holds the response open and a deadline here would cut a healthy download in
  // half. It gets sendForStream below, which puts the same deadline on the wait for the
  // response headers and none on the body.
  async function send(url, init = {}) {
    try {
      return await client.fetch(url, { ...init, signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) });
    } catch (err) {
      err.unanswered = true; // the store may still carry it out
      throw err;
    }
  }

  // A write that the store refuses when somebody else was first. AWS, R2 and current MinIO check this
  // in one step. Backblaze answers 501, and Google ignores the header, so there the caller only has its
  // own look before and after. Until a store has shown that it can, a failure is tried without it.
  let conditional;
  async function sendIf(onlyIf, url, init) {
    const asked = { ...init, headers: { ...init.headers, ...(onlyIf === 'new' ? { 'If-None-Match': '*' } : { 'If-Match': onlyIf }) } };
    if (conditional === undefined) {
      // Not through client.fetch: it repeats a 501 until the time is up.
      const res = await client.sign(url, { ...asked, signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) }).then((req) => fetch(req)).catch((err) => {
        if (err.name !== 'TimeoutError') return null;
        err.unanswered = true;
        throw err;
      });
      if (res?.ok || res?.status === 412) conditional = true;
      if (res?.status === 501) conditional = false;
      if (conditional) return res;
      if (res) await drain(res);
    }
    return send(url, conditional ? asked : init);
  }

  function sendForStream(url, init = {}) {
    return headersWithin(STORAGE_TIMEOUT_MS, (signal) => client.fetch(url, { ...init, signal }));
  }

  // Drain a response body we don't need, so the underlying socket is released.
  async function drain(res) {
    try {
      if (res.body) await res.arrayBuffer();
    } catch {
      /* ignore */
    }
  }

  // Paginated ListObjectsV2. `delimiter` groups by "folder" (returns CommonPrefixes);
  // without it, returns every Key under the prefix. Handles >1000 keys via continuation.
  async function* listPages(fullPrefix, delimiter) {
    let token;
    do {
      const u = new URL(`${endpoint}/${bucket}`);
      u.searchParams.set('list-type', '2');
      u.searchParams.set('prefix', fullPrefix);
      if (delimiter) u.searchParams.set('delimiter', delimiter);
      if (token) u.searchParams.set('continuation-token', token);
      const res = await send(u.toString());
      if (!res.ok) {
        await drain(res);
        throw new Error(`s3 list failed: ${res.status}`);
      }
      const xml = await res.text();
      yield xml;
      token = /<IsTruncated>\s*true\s*<\/IsTruncated>/.test(xml)
        ? decodeXml(xml.match(/<NextContinuationToken>(.*?)<\/NextContinuationToken>/s)?.[1] ?? '')
        : undefined;
    } while (token);
  }

  // Top-level artifact namespaces (slugs), via delimiter grouping.
  async function listSlugs() {
    const slugs = [];
    for await (const xml of listPages(prefix, '/')) {
      for (const block of xml.matchAll(/<CommonPrefixes>(.*?)<\/CommonPrefixes>/gs)) {
        const p = block[1].match(/<Prefix>(.*?)<\/Prefix>/s)?.[1];
        if (p == null) continue;
        const slug = decodeXml(p).slice(prefix.length).replace(/\/$/, '');
        if (SLUG_LIKE.test(slug)) slugs.push(slug); // skip probe/junk objects
      }
    }
    return slugs;
  }

  // Every storage key (slug/relpath) under one slug namespace.
  async function listKeys(slug) {
    const keys = [];
    for await (const xml of listPages(`${prefix}${slug}/`, undefined)) {
      for (const block of xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)) {
        const k = block[1].match(/<Key>(.*?)<\/Key>/s)?.[1];
        if (k != null) keys.push(decodeXml(k).slice(prefix.length));
      }
    }
    return keys;
  }

  async function copyObject(srcKey, destKey) {
    const res = await send(objectUrl(destKey), {
      method: 'PUT',
      headers: { 'x-amz-copy-source': `/${bucket}/${encodeKey(prefix + srcKey)}` },
    });
    if (!res.ok) {
      await drain(res);
      throw new Error(`s3 copy ${srcKey} -> ${destKey}: ${res.status}`);
    }
    // S3 can send 200 first and the failure in the body.
    const answer = await res.text().catch((err) => { err.unanswered = true; throw err; });
    if (answer.includes('<Error>')) throw new Error(`s3 copy ${srcKey} -> ${destKey} failed`);
  }

  // A folder holds up to thousands of objects. After a failure no new call starts, and the ones that
  // run are waited for, so nothing lands after the caller has moved on.
  // `before` runs ahead of each call and throws when the caller's time is up.
  async function forEachKey(keys, before, run) {
    const queue = keys.values();
    let failure;
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (const key of queue) {
        if (failure) return;
        try {
          before?.();
          await run(key);
        } catch (err) {
          if (!failure || err.unanswered) failure = err;
        }
      }
    }));
    if (failure) throw failure;
  }

  async function deleteKeys(keys, before) {
    await forEachKey(keys, before, async (key) => {
      const res = await send(objectUrl(key), { method: 'DELETE' });
      if (!res.ok && res.status !== 404) {
        await drain(res);
        throw new Error(`s3 delete ${key}: ${res.status}`);
      }
      await drain(res);
    });
  }

  const backend = {
    kind: 's3',
    streams: true,

    async getBuffer(key) {
      const res = await send(objectUrl(key));
      if (res.status === 404) {
        await drain(res);
        return null;
      }
      if (!res.ok) {
        await drain(res);
        throw new Error(`s3 get ${key}: ${res.status}`);
      }
      return Buffer.from(await res.arrayBuffer());
    },

    async head(key) {
      const res = await send(objectUrl(key), { method: 'HEAD' });
      await drain(res);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`s3 head ${key}: ${res.status}`);
      const len = res.headers.get('content-length');
      // Last-Modified is what the sweep's age floor reads (lib/artifact-files.js). Every s3 and
      // s3-compatible store sends it on a HEAD; a store that does not leaves mtime undefined and
      // the sweep keeps the file rather than guessing.
      const modified = Date.parse(res.headers.get('last-modified') || '');
      return {
        size: len == null ? undefined : Number(len),
        fingerprint: res.headers.get('etag'),
        ...(Number.isFinite(modified) ? { mtime: modified } : {}),
      };
    },

    async get(key, { range, ifMatch } = {}) {
      const headers = {};
      if (range) headers.Range = `bytes=${range.start}-${range.end}`;
      if (ifMatch !== undefined) headers['If-Match'] = ifMatch;
      const res = await sendForStream(objectUrl(key), { headers });
      if (res.status === 404) {
        await drain(res);
        return null;
      }
      const fingerprint = res.headers.get('etag');
      if (ifMatch !== undefined && (res.status === 412 || (res.ok && ifMatch !== fingerprint))) {
        await res.body?.cancel();
        return { changed: true };
      }
      if (res.status !== (range ? 206 : 200) || !fingerprint || fingerprint.startsWith('W/')) {
        await drain(res);
        throw new Error(`s3 get ${key}: ${res.status}`);
      }
      const len = res.headers.get('content-length');
      return {
        stream: Readable.fromWeb(res.body),
        size: len == null ? undefined : Number(len),
        fingerprint,
      };
    },

    async put(key, data, { contentType, onlyIf } = {}) {
      const body = typeof data === 'string' ? Buffer.from(data) : data;
      const headers = {};
      if (contentType) headers['Content-Type'] = contentType;
      const init = { method: 'PUT', headers, body };
      const res = await (onlyIf ? sendIf(onlyIf, objectUrl(key), init) : send(objectUrl(key), init));
      if (onlyIf && [409, 412, ...(onlyIf === 'new' ? [] : [404])].includes(res.status)) {
        await drain(res);
        return false;
      }
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`s3 put ${key}: ${res.status} ${detail}`.trim());
      }
      await drain(res);
    },

    async listMetas() {
      const slugs = await listSlugs();
      const metas = await Promise.all(
        slugs.map(async (slug) => {
          const buffer = await this.getBuffer(`${slug}/meta.json`).catch(() => null);
          return buffer ? { slug, buffer } : null; // skip in-flight/corrupt items
        }),
      );
      return metas.filter(Boolean);
    },

    listKeys,

    // There is no move: S3 cannot rename a folder. server.js copies, stores the new record, then deletes.

    // Copy every content object under src/ to dst/, skipping src/meta.json (the caller writes
    // the copy's meta last). Server-side CopyObject keeps bytes off this process.
    async copySlug(srcSlug, dstSlug, { before } = {}) {
      const keys = (await listKeys(srcSlug)).filter((key) => key !== `${srcSlug}/meta.json` && !key.startsWith(`${srcSlug}/versions/`));
      await forEachKey(keys, before, (key) => copyObject(key, `${dstSlug}/${key.slice(srcSlug.length + 1)}`));
    },

    // Remove one object. deleteKeys already treats a 404 as done, which is what a conversion
    // needs: it asks for the old type's files without checking whether each one is there.
    async delete(key) {
      await deleteKeys([key]);
    },

    // The record goes last. While it is there the address is taken, so no other server can put a new
    // file where this one is still deleting. The caller has made the record invisible before.
    async deleteSlug(slug, { before } = {}) {
      const keys = await listKeys(slug);
      const meta = `${slug}/meta.json`;
      await deleteKeys(keys.filter((k) => k !== meta), before);
      if (keys.includes(meta)) await deleteKeys([meta], before);
    },

    async init() {
      // Boot probe: prove the bucket is reachable and writable before accepting traffic, so
      // a misconfigured store crashes at startup (like the ARTIFACTS_API_KEY check) rather
      // than on first publish. The probe key is random and lives outside any slug namespace
      // (SLUG_LIKE also filters it from listings), so concurrent/rolling boots never race.
      const probeKey = `_boot_probe/${randomUUID()}`;
      const url = `${endpoint}/${bucket}/${encodeKey(prefix + probeKey)}`;
      let lastErr;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const put = await send(url, { method: 'PUT', body: Buffer.from('ok') });
          // 4xx is a hard config error (bad creds, missing bucket, denied) — fail fast, no
          // retry. Only network errors and 5xx are transient and worth backing off on.
          if (put.status >= 400 && put.status < 500) {
            await drain(put);
            throw new Error(
              `S3 boot probe rejected (${put.status}) — check S3_BUCKET, credentials, and bucket policy`,
            );
          }
          if (!put.ok) {
            await drain(put);
            throw new Error(`transient S3 error ${put.status}`);
          }
          await drain(put);
          // A leftover probe object is harmless, so the start does not wait for this.
          send(url, { method: 'DELETE' }).then(drain, () => {});
          return;
        } catch (err) {
          if (/boot probe rejected/.test(err.message)) throw err; // config error: don't retry
          lastErr = err;
          if (attempt < 3) await sleep(250 * 2 ** attempt);
        }
      }
      throw new Error(`S3 storage unreachable after retries: ${lastErr?.message ?? 'unknown error'}`);
    },
  };

  return backend;
}
