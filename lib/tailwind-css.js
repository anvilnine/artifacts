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
  const words = source.match(/[^<>"'`\s{}()=;,]*[^<>"'`\s{}()=;,:.]/g) ?? [];
  for (const [, ...quoted] of source.matchAll(/"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\$]*)`/g)) {
    words.push(...quoted.find((text) => text !== undefined).split(/\s+/));
  }
  return [...new Set(words)].filter((name) => name && name.length < 120);
}

// A page that configures Tailwind, or hands it CSS to process, keeps the browser compiler: the build
// here sees only class names.
export const keepsBrowserTailwind = (source) => /\btailwind\s*(?:\??\.\s*config\b|\[)|text\/tailwindcss/.test(source);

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
