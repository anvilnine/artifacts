// What `artifacts publish` and the bridge's path tools both need to send a file.
import { APP_TYPES } from './app-types.js';
import { isBinary } from './artifact-files.js';

export const EXT_TYPES = {
  '.html': 'html', '.htm': 'html', '.jsx': 'jsx', '.tsx': 'tsx', '.md': 'md', '.markdown': 'md',
  '.bpmn': 'bpmn', '.pdf': 'pdf',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.gif': 'image',
  ...Object.fromEntries(APP_TYPES.map((type) => ['.' + type, type])),
};

// The API takes binary files as base64 in the same field as text uploads.
export const publishContent = (bytes, type) => bytes.toString(isBinary(type) ? 'base64' : 'utf8');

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
