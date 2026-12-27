// The stylesheet a React page's Tailwind classes need, built once at publish instead of in every
// visitor's browser. It runs the same browser build the viewer ships (shells/tailwindcss-3.4.17.js)
// in a `vm` context, against a stand-in document whose only content is the class names found in the
// source. Runs in the React compiler's child, which bounds its time and memory.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let script;

// Close to Tailwind's own extractor: every run of class-like characters is a candidate, and so is
// every word of a quoted string, which keeps `bg-[rgb(1,2,3)]` whole. The viewer loads the browser
// compiler for any class outside this list, so every name in it must be one the build saw.
export function tailwindCandidates(source) {
  // Each run, less any `:` or `.` at its end. Trimmed by hand: a regex that backtracks to find the
  // run's last other character takes quadratic time on a long run of `:` or `.`.
  const names = new Set();
  for (const [run] of source.matchAll(/[^<>"'`\s{}()=;,]+/g)) {
    let end = run.length;
    while (end && (run[end - 1] === ':' || run[end - 1] === '.')) end--;
    if (end) names.add(run.slice(0, end));
  }
  for (const [, ...quoted] of source.matchAll(/"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\$]*)`/g)) {
    for (const name of quoted.find((text) => text !== undefined).split(/\s+/)) names.add(name);
  }
  return [...names].filter((name) => name && name.length < 120);
}

// Past these the page keeps the browser compiler: real pages stay far below them. Sizes are UTF-8 bytes.
export const STYLE_LIMITS = { source: 256 * 1024, names: 10_000, bytes: 256 * 1024 };

// Whether a source is small enough to get a stylesheet. Whether its classes are all written out is the
// compiler child's to say (lib/tailwind-runtime.js), as it parses the source.
export const stylesheetSize = (source) => Buffer.byteLength(source) <= STYLE_LIMITS.source;

// Whether a built stylesheet and its list of names are small enough to keep with the page.
export const stylesheetFits = (css, known) => Buffer.byteLength(css) + Buffer.byteLength(JSON.stringify(known)) <= STYLE_LIMITS.bytes;

// A fresh context per page: the browser build remembers every class it has seen, and one page's
// stylesheet must not carry another page's names.
export async function buildTailwindCss(classes) {
  script ??= new vm.Script(readFileSync(new URL('../shells/tailwindcss-3.4.17.js', import.meta.url), 'utf8'), { filename: 'tailwindcss.js' });
  let started;
  const style = { isConnected: true, setAttribute() {}, textContent: '' };
  const document = {
    documentElement: {},
    head: { append() {}, appendChild() {} },
    body: {},
    readyState: 'complete',
    querySelectorAll: (selector) => (selector === '[class]' ? [{ classList: classes, getAttribute: () => null, tagName: 'DIV' }] : []),
    createElement: () => style,
    addEventListener() {},
  };
  class MutationObserver {
    constructor(callback) { started ??= callback; }
    observe() {}
    disconnect() {}
  }
  const context = { document, MutationObserver, console: { warn() {}, log() {}, error() {} }, setTimeout, clearTimeout, queueMicrotask, URL, TextEncoder, TextDecoder };
  context.window = context.self = context.globalThis = context;
  script.runInContext(vm.createContext(context));
  if (!started) throw new Error('Tailwind did not start');
  // In a browser the first change to the document starts the build. It ends by filling the style.
  await started([]);
  const css = style.textContent;
  if (typeof css !== 'string' || !css) throw new Error('Tailwind built no stylesheet');
  return css;
}

// Raw text in a <style> element ends at `</style`. `\/` is the same character to CSS.
export const styleText = (css) => css.replaceAll('</', '<\\/');
