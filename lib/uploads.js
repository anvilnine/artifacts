// One press is one file, or one new version of one. A client gives an upload an id of its own and sends
// it again when no answer came. The record keeps a mark of that id, so the second try finds the first
// and writes nothing.
//
// The record holds:
//   upload          the last upload with an id that wrote content. It is the content there now only
//                   while `upload.at` is still the time of that content.
//   firstUpload     the mark of the upload that made the file, once a new version wrote over it. It
//                   stays for good, so a second try of that upload never makes a second file.
//   earlierUploads  the marks of the versions written over, newest first.
//   writing         a new version that is being written, or whose server stopped while it wrote.
// A file's mark and a version's mark are made differently, so one id never answers for both.
//
// The id travels in a header, which proxies do not log the way they log an address. The record keeps a
// hash and never the id. The mark covers who sent it and the address, so the same id from another key,
// or a copy of the record at another address, matches nothing.

import { createHash } from 'node:crypto';

import { contentUpdatedAt } from './content-time.js';
import { ApiError } from './errors.js';

export const UPLOAD_ID_HEADER = 'X-Upload-Id';
// 32 characters hold 128 random bits as hex, and a UUID fits.
const UPLOAD_ID = /^[A-Za-z0-9_-]{32,64}$/;
const ADDRESS = 'abcdefghijklmnopqrstuvwxyz0123456789';

const hash = (...parts) => createHash('sha256').update(parts.join('\0')).digest();

// What the server needs of one upload, or undefined when the request names none. `who` is 'session',
// the id of a key, or 'bootstrap'.
export function uploadOf(id, who) {
  if (id === undefined) return undefined;
  if (!UPLOAD_ID.test(id)) throw new ApiError(400, `${UPLOAD_ID_HEADER} must be 32 to 64 letters, digits, dashes or underscores`);
  return {
    // For a file that no address was named for: both tries have to look in one place.
    address: [...hash('address', who, id).subarray(0, 10)].map((byte) => ADDRESS[byte % ADDRESS.length]).join(''),
    mark: (slug) => hash('mark', who, id, slug).toString('hex'),
    versionMark: (slug) => hash('version', who, id, slug).toString('hex'),
  };
}

// As many as a file keeps versions.
const EARLIER = 10;

// Call for every write of new content, with what to keep of an upload that has an id.
export function wrote(meta, upload) {
  delete meta.writing;
  if (!upload) return;
  const before = meta.upload;
  if (upload.version && before && !before.version) meta.firstUpload = before.mark;
  if (before?.version) meta.earlierUploads = [before.mark, ...(meta.earlierUploads ?? [])].slice(0, EARLIER);
  meta.upload = upload;
}

// What the record says of one upload: 'running' for an address that is only held, 'writing', 'live'
// while what it wrote is what the file holds, 'newer' when it arrived and was written over, or null.
export function uploadState(meta, mark) {
  if (meta.writing?.mark === mark) return 'writing';
  if (meta.upload?.mark === mark) {
    if (meta.upload.running) return 'running';
    return contentUpdatedAt(meta) === meta.upload.at ? 'live' : 'newer';
  }
  return meta.firstUpload === mark || meta.earlierUploads?.includes(mark) ? 'newer' : null;
}

// A version that fell off the end of the list can no longer be told from one that never arrived.
export const forgetsUploads = (meta) => (meta.earlierUploads?.length ?? 0) >= EARLIER;
