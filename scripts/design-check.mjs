// Lists the values in the dashboard's styles that are not part of the system in
// public/dashboard/base.css: spacing, sizes, type, radii, shadows, durations and colours.
//
//   node scripts/design-check.mjs                 # the dashboard stylesheets
//   node scripts/design-check.mjs <file.css> ...  # these files only
//   node scripts/design-check.mjs --inline        # also style="" in the markup and scripts
//
// Exits 1 when it finds something. Drawings inside a picture sit between `art: start` and
// `art: end` comments: their sizes are their own, their colours and timings are not.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIR = path.join(ROOT, 'public/dashboard');
// Not moved to the system yet. Take a name out once its screen is.
const SKIP = ['connect.css', 'settings.css'];

const SPACE = [0, 2, 4, 8, 12, 16, 20, 24, 32, 48];
// Small sizes: icons, controls and rows. From 100px up a size is layout, not a control.
const SIZES = [...SPACE, 1, 18, 28, 36, 44, 56, 64, 72];
const LINE_HEIGHTS = ['1', '16px', '20px', '24px'];
const WEIGHTS = ['400', '500', '600', '700', '800', 'inherit'];

const COLOUR = /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(\s*[\d.]|(?<![-\w])(white|black|red|green|blue|yellow|orange|gr[ae]y|purple|silver)(?![-\w])/i;
const px = (value) => [...value.matchAll(/(-?\d*\.?\d+)px/g)].map((m) => Math.abs(Number(m[1])));
const odd = (value, ok) => px(value).filter((n) => !ok(n)).map((n) => `${n}px`);
// Splits on commas that are not inside brackets.
const layers = (value) => value.split(/,(?![^()]*(?:\([^()]*\))*[^()]*\))/);

function judge(prop, written, art) {
  const out = [];
  // What a variable falls back to before a script sets it is not a choice about the layout.
  const value = written.replace(/var\(--(bulk-h|kb|vvh)\s*,[^()]*(\([^()]*\))?\)/g, 'var(--$1)');
  // Data URIs carry their own colour words; they are only allowed where tokens are defined.
  if (COLOUR.test(value.replace(/var\([^()]*\)/g, ''))) out.push('colour not from a token');
  if (/^(transition|animation)/.test(prop) && /(?<![-\w])(?!0m?s\b)\d*\.?\d+m?s\b/.test(value)) out.push('duration not from a token');
  if (art) return out;
  if (/^(margin|padding|gap|row-gap|column-gap|top|right|bottom|left|inset)/.test(prop)) {
    const bad = odd(value, (n) => SPACE.includes(n));
    if (/\d(r?em)\b/.test(value)) bad.push('em');
    if (bad.length) out.push(`spacing ${bad.join(' ')}`);
  }
  if (/^(min-|max-)?(width|height)$|^flex-basis$/.test(prop)) {
    const bad = odd(value, (n) => n >= 100 || SIZES.includes(n));
    if (bad.length) out.push(`size ${bad.join(' ')}`);
  }
  if (/radius/.test(prop) && value.replace(/var\([^()]*\)/g, '').match(/\d*\.?\d+(px|r?em)/)) out.push('radius not from --r-*');
  if (prop === 'font' && !/^(var\(--t-[a-z]+\)( !important)?|inherit)$/.test(value)) out.push('type not from --t-*');
  if (prop === 'font-size' && !/^(var\(--[\w-]+\)( !important)?|inherit)$/.test(value)) out.push('type size not from a token');
  // Two weights on one line is the range an @font-face file covers.
  if (prop === 'font-weight' && !value.includes(' ') && !WEIGHTS.includes(value)) out.push('weight outside 400 to 800');
  if (prop === 'line-height' && !LINE_HEIGHTS.includes(value) && !value.startsWith('var(')) out.push('line height outside the scale');
  if (prop === 'box-shadow' || prop === 'filter') {
    // A soft shadow is elevation, and elevation has three levels.
    const soft = layers(value).some((l) => !l.includes('var(--lift-') && /^\s*(inset\s+)?-?[\d.]+(px)?\s+-?[\d.]+(px)?\s+[1-9][\d.]*px/.test(l));
    if (soft || /drop-shadow\(/.test(value)) out.push('shadow not from --lift-*');
  }
  return out;
}

export function checkCss(text, { tokens = false } = {}) {
  const found = [];
  let art = false;
  let start = 0;
  let line = 1;
  let quote = '';
  let depth = 0;
  let chunk = '';
  const flush = () => {
    const m = /^\s*([\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(chunk);
    chunk = '';
    // `a:hover` reaches here only as a selector, which ends in `{` and is dropped there.
    if (!m) return;
    const [, prop, value] = m;
    // The token blocks of base.css are where raw values belong.
    if (tokens && prop.startsWith('--')) return;
    for (const why of judge(prop.toLowerCase(), value, art)) found.push({ line: start, prop, value, why });
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') line++;
    if (!quote && c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const comment = text.slice(i, end < 0 ? undefined : end + 2);
      if (/art: start/.test(comment)) art = true;
      if (/art: end/.test(comment)) art = false;
      line += comment.split('\n').length - 1;
      i += comment.length - 1;
      continue;
    }
    if (quote) { if (c === quote && text[i - 1] !== '\\') quote = ''; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '{') { chunk = ''; continue; }
    else if ((c === ';' && !depth) || c === '}') { flush(); continue; }
    if (!chunk.trim()) start = line;
    chunk += c;
  }
  return found;
}

// style="..." and cssText in the markup and the scripts: the same rules, one declaration at a time.
function checkInline(text) {
  const found = [];
  text.split('\n').forEach((row, i) => {
    for (const m of row.matchAll(/(?:\sstyle="|cssText\s*=\s*['"`])([^"'`]*)/g)) {
      for (const f of checkCss(`x{${m[1]}}`)) found.push({ ...f, line: i + 1 });
    }
  });
  return found;
}

function main(args) {
  const inline = args.includes('--inline');
  const named = args.filter((a) => a !== '--inline');
  const files = named.length
    ? named.map((f) => path.resolve(f))
    : readdirSync(DIR).filter((f) => f.endsWith('.css') && !SKIP.includes(f)).sort().map((f) => path.join(DIR, f));
  const results = files.map((f) => [f, checkCss(readFileSync(f, 'utf8'), { tokens: path.basename(f) === 'base.css' })]);
  if (inline) {
    const pages = [path.join(ROOT, 'public/index.html'), ...readdirSync(DIR).filter((f) => f.endsWith('.js')).map((f) => path.join(DIR, f))];
    results.push(...pages.map((f) => [f, checkInline(readFileSync(f, 'utf8'))]));
  }
  let count = 0;
  for (const [file, found] of results) {
    for (const f of found) console.log(`${path.relative(ROOT, file)}:${f.line}  ${f.why}  (${f.prop}: ${f.value.slice(0, 80)})`);
    count += found.length;
  }
  if (!named.length) console.log(`Not checked: ${SKIP.join(', ')}. Name one to check it.`);
  console.log(count ? `${count} values outside the system` : 'Every value is from the system.');
  if (count) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
