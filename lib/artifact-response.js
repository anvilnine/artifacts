import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { constants, createGzip, gzip } from 'node:zlib';

const GZIP_LEVEL = constants.Z_BEST_SPEED;
const GZIP_VERSION = `gzip-${GZIP_LEVEL}-${process.versions.zlib}-${process.versions.node}`;

export function entityTag(parts, body) {
  const hash = createHash('sha256').update(JSON.stringify(parts));
  if (body !== undefined) hash.update(body);
  return `"${hash.digest('base64url')}"`;
}

export function responseEncoding(req, res, type, size) {
  if (!(size >= 1024) || !/^(text\/|application\/(json|[\w.+-]+\+json|javascript|wasm|xml)(?:;|$)|image\/svg\+xml(?:;|$))/i.test(type)) return;
  res.vary('Accept-Encoding');
  if (!(req.method === 'GET' && req.get('Range')) && req.acceptsEncodings('gzip', 'identity') === 'gzip') {
    return GZIP_VERSION;
  }
}

export function notModified(req, res, tag) {
  res.set('ETag', tag);
  const condition = req.get('If-None-Match');
  if (!condition) return false;
  // If-None-Match uses weak comparison. A comma can also occur inside an opaque tag.
  const tags = condition.matchAll(/(?:^|,)[ \t]*(?:W\/)?("[^"]*")[ \t]*(?=,|$)/g);
  if (condition.trim() !== '*' && !Array.from(tags).some(([, value]) => value === tag)) return false;
  res.status(304).end();
  return true;
}

export function artifactGzip() {
  return createGzip({ level: GZIP_LEVEL });
}

// The same gzip as artifactGzip, for bytes kept in memory and sent more than once.
const gzipAsync = promisify(gzip);
export const gzipBytes = (bytes) => gzipAsync(bytes, { level: GZIP_LEVEL });
