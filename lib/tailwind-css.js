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
  const names = new Set(source.match(/[^<>"'`\s{}()=;,]*[^<>"'`\s{}()=;,:.]/g));
  for (const [, ...quoted] of source.matchAll(/"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\$]*)`/g)) {
    for (const name of quoted.find((text) => text !== undefined).split(/\s+/)) names.add(name);
  }
  return [...names].filter((name) => name && name.length < 120);
}

// Past these the page keeps the browser compiler: real pages stay far below them.
export const STYLE_LIMITS = { source: 256 * 1024, names: 10_000, bytes: 256 * 1024 };

// A class name put together while the page runs, as in `bg-${color}-500`, `${color}-500`, 'text-' + size
// or color + '-500'. It also catches some strings that are not class names, which costs only speed.
const ASSEMBLED = /[\w\-:/[\].]\$\{|\$\{[^{}`]*\}[-:/[\]]|['"](?:[a-z\d]+:)*-?[a-z][a-z\d]*(?:-[a-z\d]+)*-['"]\s*\+|\+\s*['"]-[a-z\d]/;

// The build here sees only class names written out in the source. Whenever the page could need more,
// it keeps the browser compiler, as before stylesheets were built: it names Tailwind at all (a config,
// `tailwind.colors`, `text/tailwindcss`, its own copy of Tailwind), it puts class names together at
// run time, or it is very large.
export const buildsStylesheet = (source) => source.length <= STYLE_LIMITS.source && !/tailwind/.test(source) && !ASSEMBLED.test(source);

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
