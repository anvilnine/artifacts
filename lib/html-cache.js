import { buffer } from 'node:stream/consumers';
import { artifactGzip } from './artifact-response.js';
import { sourceKey } from './artifact-files.js';
import { contentRevision } from './revision.js';

const MAX_PAGES = 512;
const MAX_BYTES = 16 * 1024 * 1024;
const MIN_GZIP_SIZE = 64 * 1024;

async function compress(bytes) {
  const stream = artifactGzip();
  stream.end(bytes);
  return buffer(stream);
}

export function createHtmlCache(storage) {
  const pages = new Map();
  let used = 0;

  function trim() {
    while (pages.size > MAX_PAGES || used > MAX_BYTES) {
      const [slug, oldest] = pages.entries().next().value;
      used -= oldest.cost;
      pages.delete(slug);
    }
  }

  function createPage(slug, key, { fingerprint, size }) {
    let pending;
    let tooLarge = false;
    async function load() {
      const got = await storage.get(key, { ifMatch: fingerprint, buffered: true });
      if (!got?.stream) return null;
      const bytes = await buffer(got.stream);
      if (bytes.length !== size) return null;
      // A local file can also change in place while the open handle is being read.
      if (storage.kind !== 's3' && (await storage.head(key))?.fingerprint !== fingerprint) return null;
      page.revision ??= contentRevision('html', bytes);
      return bytes;
    }

    const page = {
      fingerprint, size,
      // Allow for the key, marker, revision and two pairs of fixed-length tag hashes.
      cost: 2 * (slug.length + key.length + fingerprint.length) + 512,
      read() {
        pending ??= load().catch(err => {
          // A timeout has used the full read deadline. Do not retry it in this request.
          if (err.name === 'TimeoutError' || err.name === 'AbortError') throw err;
          return null;
        }).finally(() => { pending = undefined; });
        return pending;
      },
      gzip(bytes) {
        if (tooLarge || size < MIN_GZIP_SIZE || size > MAX_BYTES) return null;
        page.compressed ??= compress(bytes).then(body => {
          // Send this copy once. Stream later requests without evicting unrelated pages.
          if (body.buffer.byteLength > MAX_BYTES / 4) {
            tooLarge = true;
            page.compressed = undefined;
            return body;
          }
          // Another version may have replaced this one during compression.
          if (pages.get(slug) === page) {
            const cost = body.buffer.byteLength;
            page.cost += cost;
            used += cost;
            trim();
          }
          return body;
        }).catch(() => {
          page.compressed = undefined;
          return null;
        });
        return page.compressed;
      },
    };
    return page;
  }

  return async function lookup(slug, bodyRevision) {
    // SQL stores would have to read and hash the source to supply a fingerprint.
    if (!storage.streams) return null;
    const previous = pages.get(slug);
    // A small unconditional GET is cheaper with the usual single read. This hint
    // only skips the cache. The caller still checks the revision against the bytes.
    if (bodyRevision && previous?.revision === bodyRevision && previous.size < MIN_GZIP_SIZE &&
        (previous.gzipTag || previous.identityTag)) return null;
    const key = sourceKey({ slug, type: 'html' });
    const info = await storage.head(key).catch(() => null);
    const old = pages.get(slug);
    if (old) {
      pages.delete(slug);
      used -= old.cost;
    }
    if (!info?.fingerprint || info.unreadable || info.fingerprint.startsWith('W/') ||
        !Number.isSafeInteger(info.size)) return null;
    const page = old?.fingerprint === info.fingerprint && old.size === info.size
      ? old : createPage(slug, key, info);
    pages.set(slug, page);
    used += page.cost;
    trim();
    return page;
  };
}
