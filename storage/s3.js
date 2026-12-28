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

import { checkRecord, readRecords, reuseRecord } from './read-many.js';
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

// A string cut from a listing page can keep the whole page in memory. This makes a copy of its own,
// for one kept after the list: a slug or an ETag.
const own = (text) => Buffer.from(text).toString();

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

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const done = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', done); resolve(); }, ms);
  signal?.addEventListener('abort', done, { once: true });
});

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
  // A download piped straight to the viewer gets a deadline on headers only, so a slow
  // reader can finish. A buffered read needs the deadline through the last byte.
  // Older hosted stores have no ETags in LIST. A failed write can still land
  // after the next GET, so that slug needs fresh reads for the rest of this run.
  const hosted = process.env.HOSTED === '1';
  const stamps = new Map();
  const uncertain = new Set();
  let manyAssets = false;
  let fastSizeList = false;
  // What an ordinary list took the last time it read every record, and the last time it walked every
  // object instead. Walking skips the record reads but pages through every version and preview, so
  // with many of those, or a slow store, it costs more. See listMetas.
  let readAllMs;
  let readAllRows = 0;
  let walkMs;
  let sinceWalk = 0;
  // Lists between two tries of the walk while it is the dearer way: 20, then 40 and 80 while it stays so.
  let walkAgain = 20;
  let walkMisses = 0;
  // False once a listing showed a record without a strong ETag. Then no list can tell an unchanged
  // record from a changed one, so ordinary lists read every record and reuse nothing.
  let listTags;
  // `response` is missing when no answer came, and then the write can still land. A 412 or a 501 wrote
  // nothing.
  function noteWrite(key, method, response) {
    if (!hosted || !key) return;
    const slug = key.split('/')[0];
    stamps.delete(slug);
    const known = response?.ok || [412, 501].includes(response?.status) || (method === 'DELETE' && response?.status === 404);
    if (!known) uncertain.add(slug);
  }

  // Asks again as client.fetch does, but not a store that says it is full: that took half a minute.
  async function ask(url, init) {
    for (let i = 0; ; i++) {
      init.signal.throwIfAborted();
      const res = await fetch(await client.sign(url, init));
      if ((res.status < 500 && res.status !== 429) || res.status === 507 || i === 10) return res;
      await drain(res);
      // An aborted request stops waiting too: a usage report drops its listing once HEADs are done.
      await sleep(Math.random() * 50 * 2 ** i, init.signal);
    }
  }

  async function send(url, init = {}, changedKey) {
    let response;
    try {
      const timeout = AbortSignal.timeout(STORAGE_TIMEOUT_MS);
      response = await ask(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
      return response;
    } catch (err) {
      err.unanswered = true; // the store may still carry it out
      throw err;
    } finally {
      noteWrite(changedKey, init.method, response);
    }
  }

  // A guarded write: the store refuses it when somebody else was first. AWS, R2 and current MinIO check
  // that in one step. Backblaze answers 501 and Google ignores the header, so there only a look before
  // and after is left. `guards` says which it is, undefined until the store has shown it. The proof comes
  // from an object that nobody else uses. A 409, a 503 or a lost connection on a real file proves nothing.
  let guards;
  let learning;
  const guard = (onlyIf) => (onlyIf === 'new' ? { 'If-None-Match': '*' } : { 'If-Match': onlyIf });
  const newProbe = () => `${endpoint}/${bucket}/${encodeKey(`${prefix}_boot_probe/${randomUUID()}`)}`;

  // `url` is a probe object that is there already.
  function learnGuards(url) {
    learning ??= (async () => {
      const probe = url ?? newProbe();
      try {
        if (!url) {
          const res = await send(probe, { method: 'PUT', body: Buffer.from('ok') });
          await drain(res);
          if (!res.ok) return;
        }
        // Both must be refused. Not through send: it repeats a 501 until the time is up.
        const answers = await Promise.all(['new', '"none"'].map(async (onlyIf) => {
          const init = { method: 'PUT', body: Buffer.from('ok'), headers: guard(onlyIf), signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) };
          const res = await fetch(await client.sign(probe, init));
          await drain(res);
          return res.status;
        }));
        if (answers.every((status) => status === 412)) guards = true;
        else if (answers.some((status) => status === 501 || status < 300)) guards = false;
      } catch {
        // Not known yet. The next guarded write asks again.
      } finally {
        // A leftover probe object is harmless, so nobody waits for this.
        send(probe, { method: 'DELETE' }).then(drain, () => {});
        learning = undefined;
      }
    })();
    return learning;
  }

  // Resolves to null when the look before the write shows that somebody else was first. A guarded write
  // is repeated only with its guard.
  async function sendGuarded(onlyIf, url, init, key) {
    const since = performance.now();
    // The caller has checked its time. Finding out what the store can do must not carry it far past that.
    const inTime = () => {
      if (performance.now() - since > STORAGE_TIMEOUT_MS) throw new DOMException('The storage did not answer in time', 'TimeoutError');
    };
    if (guards === undefined) await learnGuards();
    inTime();
    // This store may ignore the guard, so look first, as below.
    if (guards === undefined) {
      const there = await backend.head(key);
      inTime();
      if (onlyIf === 'new' ? there : there?.fingerprint !== onlyIf) return null;
    }
    if (guards !== false) {
      const asked = { ...init, headers: { ...init.headers, ...guard(onlyIf) }, signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) };
      for (let i = 0; ; i++) {
        let res;
        try {
          res = await fetch(await client.sign(url, asked));
        } catch (err) {
          err.unanswered = true;
          throw err;
        } finally {
          noteWrite(key, init.method, res);
        }
        if (res.status === 501 && guards === undefined) {
          guards = false;
          await drain(res);
          break;
        }
        if ((res.status < 500 && res.status !== 429) || [501, 507].includes(res.status) || i === 10) return res;
        await drain(res);
        await sleep(Math.random() * 50 * 2 ** i);
      }
    }
    const there = await backend.head(key);
    inTime();
    if (onlyIf === 'new' ? there : there?.fingerprint !== onlyIf) return null;
    return send(url, init, key);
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
  async function* listPages(fullPrefix, delimiter, strict = false, signal) {
    let token;
    do {
      const u = new URL(`${endpoint}/${bucket}`);
      u.searchParams.set('list-type', '2');
      u.searchParams.set('prefix', fullPrefix);
      if (delimiter) u.searchParams.set('delimiter', delimiter);
      if (token) u.searchParams.set('continuation-token', token);
      const res = await send(u.toString(), { signal });
      if (!res.ok) {
        await drain(res);
        throw new Error(`s3 list failed: ${res.status}`);
      }
      const xml = await res.text();
      const truncated = xml.match(/<IsTruncated>\s*(true|false)\s*<\/IsTruncated>/)?.[1];
      const next = truncated === 'true' ? decodeXml(xml.match(/<NextContinuationToken>(.*?)<\/NextContinuationToken>/s)?.[1] ?? '') : undefined;
      if (strict && (!truncated || !/<ListBucketResult[ >]/.test(xml) || !/<\/ListBucketResult>\s*$/.test(xml) ||
          (truncated === 'true' && (!next || next === token)))) throw new Error('Incomplete storage listing');
      // A folder listing counts its folders too, so only a listing of objects can be checked this far.
      if (strict && !delimiter) {
        const entries = (xml.match(/<Contents>/g) || []).length;
        const count = xml.match(/<KeyCount>(\d+)<\/KeyCount>/)?.[1];
        if (entries !== (xml.match(/<\/Contents>/g) || []).length || xml.includes('<CommonPrefixes>') ||
            (count !== undefined && Number(count) !== entries)) throw new Error('Incomplete storage listing');
      }
      yield xml;
      token = next;
    } while (token);
  }

  // An object and the ETag that came with it. A listing shows the same ETag for the same object, so a
  // record read here can be reused by the next list without another GET. A weak tag names no bytes.
  async function readStamped(key, { signal } = {}) {
    const res = await send(objectUrl(key), { signal });
    if (res.status === 404) {
      await drain(res);
      return null;
    }
    if (!res.ok) {
      await drain(res);
      throw new Error(`s3 get ${key}: ${res.status}`);
    }
    const tag = res.headers.get('etag');
    return { buffer: Buffer.from(await res.arrayBuffer()), stamp: tag && !tag.startsWith('W/') ? tag : undefined };
  }

  // Top-level artifact namespaces (slugs), via delimiter grouping.
  async function listSlugs(strict = false, signal) {
    const slugs = [];
    for await (const xml of listPages(prefix, '/', strict, signal)) {
      for (const block of xml.matchAll(/<CommonPrefixes>(.*?)<\/CommonPrefixes>/gs)) {
        const p = block[1].match(/<Prefix>(.*?)<\/Prefix>/s)?.[1];
        if (p == null) continue;
        const slug = decodeXml(p).slice(prefix.length).replace(/\/$/, '');
        if (SLUG_LIKE.test(slug)) slugs.push(own(slug)); // skip probe/junk objects
      }
    }
    return slugs;
  }

  // Every storage key (slug/relpath) under one slug namespace.
  async function listKeys(slug, { strict = false, signal } = {}) {
    const keys = [];
    for await (const xml of listPages(`${prefix}${slug}/`, undefined, strict, signal)) {
      for (const block of xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)) {
        const k = block[1].match(/<Key>(.*?)<\/Key>/s)?.[1];
        if (strict && !k) throw new Error('Missing storage key');
        if (k != null) keys.push(decodeXml(k).slice(prefix.length));
      }
    }
    return keys;
  }

  // For a usage report's walk: read records from the last slug down, as wide as a full read, until
  // the reads reach the folder the walk is in. So a walk that slows down, as when a site gains
  // thousands of assets, costs no more than reading every record. Folders sort as the listing does:
  // "a-b/" before "a/". `passed(folder)` says each folder before this one is complete, and whether
  // the two have met. `finish()` gives the lowest folder read from the end and those records.
  function raceFromEnd(store, width, unreadable, signal) {
    let through = '';
    let low;
    let listed = false;
    const records = [];
    const stop = new AbortController();
    const reading = (async () => {
      const slugs = await listSlugs(false, signal ? AbortSignal.any([signal, stop.signal]) : stop.signal);
      listed = true;
      let next = slugs.length;
      await Promise.all(Array.from({ length: Math.min(width, slugs.length) }, async () => {
        while (next > 0 && `${slugs[next - 1]}/` >= through) {
          const i = --next;
          low = `${slugs[i]}/`;
          try {
            const read = await store.readRecord(`${slugs[i]}/meta.json`, { signal });
            records[i] = read && { slug: slugs[i], ...read };
          } catch {
            signal?.throwIfAborted();
            unreadable?.(slugs[i]);
          }
        }
      }));
    })();
    reading.catch(() => {});
    return {
      passed(folder) {
        through = folder;
        return low !== undefined && through >= low;
      },
      async finish() {
        if (!listed) stop.abort();
        await reading.catch(err => { if (listed || !stop.signal.aborted) throw err; });
        return { low, records: records.filter(Boolean) };
      },
    };
  }

  // The code says to storage/index.js which answers are a refusal.
  const failed = (message, res) => Object.assign(new Error(message), { code: `S3_${res.status}` });

  async function copyObject(srcKey, destKey) {
    const res = await send(objectUrl(destKey), {
      method: 'PUT',
      headers: { 'x-amz-copy-source': `/${bucket}/${encodeKey(prefix + srcKey)}` },
    }, destKey);
    if (!res.ok) {
      await drain(res);
      throw failed(`s3 copy ${srcKey} -> ${destKey}: ${res.status}`, res);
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
      const res = await send(objectUrl(key), { method: 'DELETE' }, key);
      if (!res.ok && res.status !== 404) {
        await drain(res);
        throw failed(`s3 delete ${key}: ${res.status}`, res);
      }
      await drain(res);
    });
  }

  const backend = {
    kind: 's3',
    streams: true,

    async getBuffer(key, options) {
      return (await readStamped(key, options))?.buffer ?? null;
    },

    // A record with the ETag of the bytes read: { buffer, stamp } or null.
    readRecord: readStamped,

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

    async get(key, { range, ifMatch, buffered } = {}) {
      const headers = {};
      if (range) headers.Range = `bytes=${range.start}-${range.end}`;
      if (ifMatch !== undefined) headers['If-Match'] = ifMatch;
      const res = await (buffered ? send : sendForStream)(objectUrl(key), { headers });
      if (res.status === 404) {
        await drain(res);
        return null;
      }
      const fingerprint = res.headers.get('etag');
      if (ifMatch !== undefined && (res.status === 412 || (res.ok && ifMatch !== fingerprint))) {
        await res.body?.cancel();
        return { changed: true };
      }
      // A buffered reader can hash the bytes itself when the store has no strong ETag.
      const missingTag = !fingerprint || fingerprint.startsWith('W/');
      if (res.status !== (range ? 206 : 200) || (!buffered && missingTag)) {
        await drain(res);
        throw new Error(`s3 get ${key}: ${res.status}`);
      }
      const len = res.headers.get('content-length');
      const size = len == null ? undefined : Number(len);
      if (buffered) return { bytes: Buffer.from(await res.arrayBuffer()), size, fingerprint };
      return { stream: Readable.fromWeb(res.body), size, fingerprint };
    },

    async put(key, data, { contentType, onlyIf } = {}) {
      const body = typeof data === 'string' ? Buffer.from(data) : data;
      const headers = {};
      if (contentType) headers['Content-Type'] = contentType;
      const init = { method: 'PUT', headers, body };
      const res = await (onlyIf ? sendGuarded(onlyIf, objectUrl(key), init, key) : send(objectUrl(key), init, key));
      if (!res) return false;
      if (onlyIf && [409, 412, ...(onlyIf === 'new' ? [] : [404])].includes(res.status)) {
        await drain(res);
        return false;
      }
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        const err = failed(`s3 put ${key}: ${res.status} ${detail}`.trim(), res);
        if (onlyIf && res.status >= 500 && res.status !== 507) err.unanswered = true;
        throw err;
      }
      await drain(res);
      if (onlyIf && guards) return res.headers.get('etag') || true;
    },

    // Lengths of the requested source keys, one listing page at a time: { sizes, through, done }.
    // `through` is the last key of the page, so a requested key at or before it that is not in
    // `sizes` was not there. The caller may stop early: usage reports race this against HEADs.
    async *listSourceSizes(keys, { signal } = {}) {
      const began = performance.now();
      fastSizeList = false;
      let assets = 0;
      let tagged = true;
      for await (const xml of listPages(prefix, undefined, true, signal)) {
        const sizes = new Map();
        let through;
        for (const [, block] of xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)) {
          const key = decodeXml(block.match(/<Key>(.*?)<\/Key>/s)?.[1] ?? '');
          if (!key.startsWith(prefix)) continue;
          const relative = key.slice(prefix.length);
          through = own(relative);
          // A walk reuses a record only under a strong ETag from the listing.
          if (/^[^/]+\/meta\.json$/.test(relative) && !/<ETag>(?!W\/|&quot;W\/)[^<]+<\/ETag>/.test(block)) tagged = false;
          if (!keys.has(relative)) {
            // Thousands of site assets make the listing dear: leave the rest to HEADs.
            if (/^[^/]+\/site(?:-|\/)/.test(relative) && ++assets > 1000) return;
            continue;
          }
          const size = Number(block.match(/<Size>(\d+)<\/Size>/)?.[1]);
          if (Number.isSafeInteger(size)) sizes.set(own(relative), size);
        }
        const done = !/<IsTruncated>\s*true\s*<\/IsTruncated>/.test(xml);
        // A warm report can use the record validators in LIST, but only when a whole listing costs
        // less than reading the records and gives them. Many versions can make it much slower.
        if (done) fastSizeList = tagged && performance.now() - began < readAllMs;
        yield { sizes, through, done };
      }
    },

    async listMetas({ strict = false, previous, width, unreadable, signal, withSizes = false } = {}) {
      // The dashboard passes Infinity when limits are off. Starting a signed GET for every
      // record at once can exhaust memory and sockets before the first one finishes.
      const readers = Math.min(width ?? (previous ? 128 : Infinity), 256);
      const readAll = async () => {
        const began = performance.now();
        const slugs = await listSlugs(strict, signal);
        const records = await readRecords(slugs, async slug => {
          const read = await this.readRecord(`${slug}/meta.json`, { signal });
          return read && { slug, ...read };
        }, strict, readers, unreadable, signal);
        if (!strict) [readAllMs, readAllRows] = [performance.now() - began, slugs.length];
        return records;
      };
      if (withSizes && !fastSizeList) return readAll();
      // A first list or a list in an asset-heavy store can skip walking every site directory.
      if (!previous || (!strict && (!previous.size || manyAssets || listTags === false))) return readAll();
      // An ordinary list walks only while that was the cheaper way, and tries it again now and then.
      // A count always walks: it needs every object's size.
      // What reading every record would take now: the last full read, scaled up to this many records.
      // One of an empty store says nothing: its time would stop the first walk at once.
      const fullMs = readAllRows ? readAllMs * Math.max(1, previous.size / readAllRows) : undefined;
      if (!strict && walkMs > fullMs && ++sinceWalk < walkAgain) return readAll();
      const began = performance.now();
      // A walk that takes longer than reading every record did stops there and reads them instead.
      // A report's walk races record reads from the end instead, so it needs no deadline.
      const deadline = strict || withSizes || fullMs === undefined ? Infinity : began + fullMs;
      const race = withSizes ? raceFromEnd(this, readers, unreadable, signal) : null;
      // A walk that had to stop counts as the dearer way until it is tried again.
      const walked = (stopped = false) => {
        if (strict) return;
        walkMs = stopped ? Infinity : performance.now() - began;
        sinceWalk = 0;
        walkMisses = walkMs > fullMs ? walkMisses + 1 : 0;
        walkAgain = walkMisses > 1 ? Math.min(walkAgain * 2, 80) : 20;
      };
      // One paged LIST supplies both record validators and content lengths.
      // Keep only the keys needed for counting, even on a site with many assets.
      const rows = new Map();
      let assets = 0;
      let pages = 0;
      let complete = true;
      for await (const xml of listPages(prefix, undefined, true)) {
        if (performance.now() > deadline) {
          walked(true);
          return readAll();
        }
        pages++;
        let folder;
        for (const [, block] of xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)) {
          const key = decodeXml(block.match(/<Key>(.*?)<\/Key>/s)?.[1] ?? '');
          if (!key || !key.startsWith(prefix)) throw new Error('Missing storage key');
          const relative = key.slice(prefix.length);
          const [slug, file] = relative.split('/', 2);
          folder = `${slug}/`;
          if (!SLUG_LIKE.test(slug) || !file) continue;
          const size = Number(block.match(/<Size>(\d+)<\/Size>/)?.[1]);
          if (!Number.isSafeInteger(size)) throw new Error('Missing storage size');
          if (!rows.has(slug)) rows.set(slug, { slug: own(slug), sizes: new Map(), sites: new Map(), total: 0, objects: 0 });
          const row = rows.get(slug);
          row.total += size;
          row.objects++;
          // Keep a total per site, not a key for every asset.
          if (file === 'site' || file.startsWith('site-')) {
            assets++;
            const folder = `${slug}/${file}`;
            if (!row.sites.has(folder)) row.sites.set(folder, { size: 0, files: 0 });
            const site = row.sites.get(folder);
            site.size += size;
            site.files++;
            continue;
          }
          if (withSizes && file !== 'meta.json' && !file.startsWith('source.') && file !== 'builds') continue;
          row.sizes.set(relative, size);
          if (relative !== `${slug}/meta.json`) continue;
          row.size = size;
          // Decoded, so it reads as the ETag header of a GET: AWS sends the quotes as &quot;. A weak
          // tag names no bytes, so it is no validator.
          const tag = block.match(/<ETag>(.+?)<\/ETag>/s)?.[1];
          const decoded = tag && decodeXml(tag);
          row.stamp = decoded && !decoded.startsWith('W/') ? own(decoded) : undefined;
          if (!row.stamp) listTags = false;
          // Older hosted stores send no ETag. A count there trusts a stamp only this server's writes
          // replace (see noteWrite). An ordinary list never does: another server's write would not.
          if (!tag && strict && hosted && !uncertain.has(slug)) {
            if (!stamps.has(slug)) stamps.set(slug, {});
            row.stamp = stamps.get(slug);
          }
        }
        if (race && folder && race.passed(folder)) {
          complete = false;
          break;
        }
      }
      const fromEnd = race ? await race.finish() : null;
      if (complete || assets > 1000) manyAssets = assets > 1000;
      if (complete) for (const slug of stamps.keys()) if (!rows.has(slug)) stamps.delete(slug);
      const walkedRows = [...rows.values()].filter(row => row.size !== undefined && (!fromEnd?.low || `${row.slug}/` < fromEnd.low));
      const records = await readRecords(walkedRows, async row => {
        const cached = reuseRecord(row, previous.get(row.slug));
        if (cached.buffer) return cached;
        const read = await this.readRecord(`${row.slug}/meta.json`);
        row.buffer = read?.buffer ?? null;
        // The record can change between the listing and this read. Only bytes the read names with the
        // same strong ETag as the listing keep it, so a later list may reuse them. Other bytes are
        // used once: a change back would hide them.
        if (typeof row.stamp === 'string' && read?.stamp !== row.stamp) row.stamp = undefined;
        const fresh = checkRecord(row, row.size);
        // A report must check the source after this GET. Only reused records can use the earlier LIST.
        if (withSizes) return { slug: fresh.slug, buffer: fresh.buffer, stamp: fresh.stamp, changing: fresh.changing };
        return fresh.changing ? fresh : reuseRecord(fresh, previous.get(row.slug));
      }, strict, readers, unreadable);
      if (race) return Object.assign(records.concat(fromEnd.records), { paged: pages > 1 });
      walked();
      return Object.assign(records, { paged: pages > 1 });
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
      const url = newProbe();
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
          // The start does not wait for this. It also removes the object.
          learnGuards(url);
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
