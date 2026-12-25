// One press is one file. A client gives an upload an id of its own and sends it again when no answer
// came. The new record keeps a mark of that id, so the second try finds the first and writes nothing.
//
// The id travels in a header, which proxies do not log the way they log an address. The record keeps a
// hash and never the id. The mark covers who sent it and the address, so the same id from another key,
// or a copy of the record at another address, matches nothing.

import { createHash } from 'node:crypto';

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
  };
}
