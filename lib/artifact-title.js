import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const TAG = /<!--[\s\S]*?-->|<\/?[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi;

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, value) => {
    if (value[0] !== '#') return ENTITIES[value.toLowerCase()];
    const code = /^#x/i.test(value) ? parseInt(value.slice(2), 16) : Number(value.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code) : '\uFFFD';
  });
}

function clean(text) {
  return decodeEntities(text).replace(/\s+/g, ' ').trim().slice(0, 200);
}

function htmlTitle(source) {
  let heading = '';
  let openHeading;
  let raw;
  for (const tag of source.matchAll(TAG)) {
    const [, close, name] = /^<(\/?)([a-z][\w:-]*)(?=[\s/>])/i.exec(tag[0]) ?? [];
    if (!name) continue;
    const type = name.toLowerCase();
    if (raw) {
      if (!close || type !== raw.type) continue;
      if (type === 'title') {
        const title = clean(source.slice(raw.start, tag.index));
        if (title) return title;
      }
      raw = null;
    } else if (!close && ['title', 'script', 'style', 'textarea', 'template'].includes(type)) {
      raw = { type, start: tag.index + tag[0].length };
    } else if (!heading && /^h[1-6]$/.test(type)) {
      if (!close) openHeading = { type, start: tag.index + tag[0].length };
      else if (openHeading?.type === type) {
        heading = clean(source.slice(openHeading.start, tag.index).replace(TAG, ''));
        openHeading = null;
      }
    }
  }
  return heading;
}

export function fileName(value) {
  if (typeof value !== 'string') return '';
  return (value.split(/[\\/]/).pop() || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
}

// The name of a React page's component. These names say nothing: nearly every page is an "App".
const PLAIN_NAMES = /^(app|page|home|index|main|component)$/i;
const DEFAULT_EXPORTS = [
  /\bexport\s+default\s+(?:async\s+)?(?:function\b\s*\*?|class\b)\s*([A-Z]\w*)/,
  /\bexport\s+default\s+([A-Z]\w*)\s*(?:;|$)/m,
  /\bexport\s*\{\s*([A-Z]\w*)\s+as\s+default\b/,
];
function componentTitle(source) {
  const name = DEFAULT_EXPORTS.map((pattern) => pattern.exec(source)?.[1]).find(Boolean);
  return !name || PLAIN_NAMES.test(name) ? '' : name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').slice(0, 200);
}

export function guessArtifactTitle(type, source, filename) {
  if (type === 'html') {
    const title = htmlTitle(source);
    if (title) return title;
  }
  if (type === 'jsx' || type === 'tsx') {
    const title = componentTitle(source);
    if (title) return title;
  }
  if (type === 'md') {
    const { marked } = require('marked');
    // A short leading heading stands alone unless it can refer to a link defined later.
    const firstLine = /^#{1,6}[ \t].{0,1024}(?:\r?\n|$)/.exec(source)?.[0];
    let heading;
    if (firstLine && !firstLine.includes('[')) heading = marked.lexer(firstLine)[0];
    if (heading?.type !== 'heading') heading = marked.lexer(source).find((token) => token.type === 'heading');
    if (heading) {
      const title = clean(marked.Parser.parseInline(heading.tokens).replace(TAG, ''));
      if (title) return title;
    }
  }
  return fileName(filename).replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ').trim().replace(/^./, (letter) => letter.toUpperCase());
}
