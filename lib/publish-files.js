// What `artifacts publish` and the bridge's path tools both need to send a file.
import { randomUUID } from 'node:crypto';
import { UPLOAD_ID_HEADER } from './uploads.js';
import { APP_TYPES } from './app-types.js';
import { isBinary } from './artifact-files.js';

export const EXT_TYPES = {
  '.html': 'html', '.htm': 'html', '.jsx': 'jsx', '.tsx': 'tsx', '.md': 'md', '.markdown': 'md',
  '.bpmn': 'bpmn', '.pdf': 'pdf',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.gif': 'image',
  ...Object.fromEntries(APP_TYPES.map((type) => ['.' + type, type])),
};

export const takesBytes = (headers, type) =>
  headers?.get('X-Takes-Bytes')?.split(',').some((kind) => kind.trim() === type);

// Decide before sending the file. Retrying a refused upload in another format could write twice.
export function fileUpload(filename, bytes, fields, headers) {
  const params = new URLSearchParams({ filename });
  const extraHeaders = {};
  const binary = isBinary(fields.type);
  if (binary) extraHeaders[UPLOAD_ID_HEADER] = randomUUID();
  if (binary && takesBytes(headers, fields.type)) {
    const { password, ...settings } = fields;
    if (password !== undefined) extraHeaders['X-Artifact-Password'] = encodeURIComponent(password);
    // Empty values clear settings on an update.
    for (const [name, value] of Object.entries(settings)) {
      if (value !== undefined) params.set(name, name === 'pdf' ? JSON.stringify(value) : String(value));
    }
    return { params, body: bytes, contentType: 'application/octet-stream', extraHeaders };
  }
  const content = bytes.toString(binary ? 'base64' : 'utf8');
  return { params, body: JSON.stringify({ ...fields, content }), contentType: 'application/json', extraHeaders };
}

// The query string of a raw upload. A setting that was not given stays out.
export function uploadParams(settings) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(settings)) if (value !== undefined && value !== '') params.set(name, value);
  return params;
}

// An answer that is not from this API must not pass for a stored upload.
export function isUpload(out, slug) {
  return typeof out?.slug === 'string' && (slug === undefined || out.slug === slug)
    && typeof out.url === 'string' && out.url.includes(`/a/${out.slug}`)
    && (out.visibility === undefined || ['public', 'private', 'password'].includes(out.visibility));
}

// A server that has this header on a list also checks `expectedRevision`. An older one ignores the
// field and overwrites.
export const REVISION_CHECK_HEADER = 'X-More-Matches';
