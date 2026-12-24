import { createHash } from 'node:crypto';
import { isAppType } from './app-types.js';
import { SOURCE_EXT } from './artifact-files.js';
import { ApiError } from './errors.js';
import { resolveRedirectTarget } from './redirect.js';

export function contentRevision(type, bytes) {
  return createHash('sha256').update(type).update('\0').update(bytes).digest('hex');
}

// Hash the same bytes the reader sees, including the target used by the 301.
export async function readSource(storage, { slug, type, target }) {
  if (!Object.hasOwn(SOURCE_EXT, type) || isAppType(type)) return null;
  const read = () => storage.getBuffer(`${slug}/source.${SOURCE_EXT[type]}`);
  if (type !== 'redirect') return read();
  const url = await resolveRedirectTarget({ meta: { target }, readSource: read });
  return url === null ? null : Buffer.from(url);
}

export class RevisionConflict extends ApiError {
  constructor(currentRevision) {
    super(409, 'The file changed. Read it again and reapply your edit.');
    this.currentRevision = currentRevision;
  }
}

export function rejectUnsupportedRevision(expectedRevision) {
  if (expectedRevision !== undefined) {
    throw new ApiError(400, 'ZIP sites and app builds do not support expectedRevision');
  }
}
