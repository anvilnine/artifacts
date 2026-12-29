import { sourceKey } from './artifact-files.js';
import { contentRevision } from './revision.js';

const MAX_IMAGES = 512;

export function createImageFrameRevision(storage) {
  const images = new Map();

  return async function imageFrameRevision(meta) {
    const key = sourceKey(meta);
    const previous = images.get(key);
    if (previous) {
      const info = await storage.head(key).catch(err => {
        // A stalled check has already spent the storage deadline.
        if (err.name === 'TimeoutError' || err.name === 'AbortError') throw err;
        return null;
      });
      if (info?.fingerprint === previous.fingerprint && info.size === previous.size && !info.unreadable) {
        return previous.revision;
      }
      images.delete(key);
    }

    // A replacement can land after HEAD. Pair the revision only with the GET's own ETag and size.
    const got = await storage.get(key, { buffered: true });
    if (!got) return null;
    const { bytes, fingerprint, size } = got;
    const revision = contentRevision('image', bytes);
    // Keep one bounded, quoted strong ETag. Other responses are good for this request alone.
    if (size === bytes.length && typeof fingerprint === 'string' && /^"[!#-~]{1,256}"$/.test(fingerprint)) {
      images.set(key, { fingerprint, size, revision });
      if (images.size > MAX_IMAGES) images.delete(images.keys().next().value);
    }
    return revision;
  };
}
