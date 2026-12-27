import { buffer } from 'node:stream/consumers';
import { sourceKey } from './artifact-files.js';
import { contentRevision } from './revision.js';

const MAX_PAGES = 512;
const MAX_BYTES = 16 * 1024 * 1024;
const SMALL_PAGE_SIZE = 64 * 1024;

export function createHtmlCache(storage) {
  const pages = new Map();
  let used = 0;

  function forget(slug) {
    const old = pages.get(slug);
    if (pages.delete(slug)) used -= old.cost;
  }

  function remember(slug, page) {
    forget(slug);
    pages.set(slug, page);
    used += page.cost;
    while (pages.size > MAX_PAGES || used > MAX_BYTES) forget(pages.keys().next().value);
  }

  function createPage(slug, key, { fingerprint, size } = {}) {
    let pending;
    async function load() {
      const got = await storage.get(key, { ifMatch: page.fingerprint, buffered: true });
      const bytes = got?.bytes ?? (got?.stream && await buffer(got.stream));
      if (!bytes) return null;
      if (!page.fingerprint) {
        // A required S3 GET already gives us the marker for these bytes.
        if (!got.fingerprint || got.fingerprint.startsWith('W/') || got.size !== bytes.length) return null;
        page.fingerprint = got.fingerprint;
        page.size = got.size;
        page.cost += 2 * got.fingerprint.length;
        const old = pages.get(slug);
        if (old?.fingerprint === page.fingerprint && old.size === page.size) {
          page.revision = old.revision;
          page.gzipTag = old.gzipTag;
          page.identityTag = old.identityTag;
        }
        remember(slug, page);
      }
      if (bytes.length !== page.size) return null;
      // A local file can also change in place while the open handle is being read.
      if (storage.kind !== 's3' && (await storage.head(key))?.fingerprint !== fingerprint) return null;
      page.revision ??= contentRevision('html', bytes);
      return bytes;
    }

    const page = {
      fingerprint, size,
      // Allow for the key, marker, revision and two pairs of fixed-length tag hashes.
      cost: 2 * (slug.length + key.length + (fingerprint?.length ?? 0)) + 512,
      read() {
        pending ??= load().catch(err => {
          // A timeout has used the full read deadline. Do not retry it in this request.
          if (err.name === 'TimeoutError' || err.name === 'AbortError') throw err;
          return null;
        }).finally(() => { pending = undefined; });
        return pending;
      },
    };
    return page;
  }

  return async function lookup(slug, bodyRevision) {
    // SQL stores would have to read and hash the source to supply a fingerprint.
    if (!storage.streams) return null;
    const previous = pages.get(slug);
    const key = sourceKey({ slug, type: 'html' });
    // Skip a round trip when we already know we need the body.
    if (storage.kind === 's3' && (!previous || (bodyRevision && previous.revision === bodyRevision))) {
      return createPage(slug, key);
    }
    // A small unconditional GET is cheaper with the usual single read. This hint
    // only skips the cache. The caller still checks the revision against the bytes.
    if (bodyRevision && previous?.revision === bodyRevision && previous.size < SMALL_PAGE_SIZE &&
        (previous.gzipTag || previous.identityTag)) return null;
    const info = await storage.head(key).catch(() => null);
    if (!info?.fingerprint || info.unreadable || info.fingerprint.startsWith('W/') ||
        !Number.isSafeInteger(info.size)) {
      forget(slug);
      return null;
    }
    const old = pages.get(slug);
    const page = old?.fingerprint === info.fingerprint && old.size === info.size
      ? old : createPage(slug, key, info);
    remember(slug, page);
    return page;
  };
}
