import { fork } from 'node:child_process';
import { ApiError } from './errors.js';
import { buildsStylesheet } from './tailwind-css.js';
import { importMessage, lineMessage, projectAlias } from '../shells/jsx-runtime.js';

const COMPILER = new URL('./react-compiler-child.js', import.meta.url);
// A publish is refused early, because whoever sent it can send it again. A reader waits: after a start, the
// pages from an older version are all compiled at their first view.
const MAX_WAITING = { publish: 4, view: 40 };
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
// Kept in step with react-compiler-child.js.
const MAX_DEPTH = 256;
let queue = Promise.resolve();
let waiting = 0;
let cacheBytes = 0;
const pages = new Map();
const pending = new Map();
const measuring = new Map();
// Pages this compiler measured, and those deeper than the publish limit. A program read from storage
// is in neither. The marks stay out of the program.
const measured = new WeakSet();
const deepPages = new WeakSet();
// For each page a publish has tried to give a stylesheet: that try, which resolves to the page with or
// without one. Publishes that arrive together share it.
const styled = new WeakMap();
// A stylesheet takes 40 to 80 ms. Past this the viewer builds it in the browser, as before.
const STYLES_MS = 5_000;

// Keep Babel for a burst of edits. Drop its heap after 30 quiet seconds and
// bound the lifetime of its caches even if publishes never stop.
const IDLE_MS = 30_000;
const MAX_JOBS = 200;
let compiler;

function startCompiler() {
  const child = fork(COMPILER, {
    execArgv: ['--max-old-space-size=256'],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    // Node's prepared code, when the image has it. A small server starts the compiler much faster with it.
    env: { NODE_ENV: 'production', ...(process.env.NODE_COMPILE_CACHE && { NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE }) },
    serialization: 'advanced',
  });
  const worker = { child, jobs: 0 };
  child.on('message', (page) => {
    measured.add(page);
    if (page.deep) {
      delete page.deep;
      deepPages.add(page);
    }
    // A reply already in the pipe can arrive after the deadline.
    if (!child.killed) worker.job?.resolve(page);
  });
  child.once('disconnect', () => {
    if (compiler === worker) compiler = undefined;
    clearTimeout(worker.idle);
  });
  child.once('close', (code, signal) => {
    // A child that hits its memory limit on its first page was stopped by that page alone, as when
    // every page had its own child: the limit is kept like any reply. A warm child's memory can
    // hold earlier pages, so any other lost reply gets one try in a new child and is not cached.
    worker.job?.resolve(signal === 'SIGABRT' && worker.jobs === 0 ? { tooLarge: true } : undefined);
  });
  child.once('error', (error) => {
    if (child.pid) child.kill('SIGKILL');
    else worker.job?.reject(error);
  });
  return worker;
}

async function runCompiler(source) {
  // An idle child can die before Node notices the closed pipe. Retry a missing
  // reply once, within the same deadline. A lost reply never reaches the cache.
  const deadline = performance.now() + 25_000;
  const page = await tryCompile(source, deadline, true) ?? await tryCompile(source, deadline, false);
  if (!page) throw compilerLimit();
  return page;
}

async function tryCompile(source, deadline, first) {
  const { reply, timedOut } = await ask(source, deadline);
  // A page that used the whole deadline would time out on one child per page too: keep the limit,
  // as that did. A retry had less time, so its timeout is not kept.
  if (timedOut) {
    if (first) return { tooLarge: true };
    throw compilerLimit();
  }
  return reply;
}

// One job for the warm child. A deadline stops the child, and the reply is whatever arrived first.
async function ask(message, deadline) {
  if (!compiler?.child.connected || compiler.child.killed) compiler = startCompiler();
  const worker = compiler;
  const { child } = worker;
  clearTimeout(worker.idle);
  child.ref();
  child.channel?.ref();
  // A quarter of a processor needs about ten seconds for 10,000 elements.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, deadline - performance.now());
  try {
    const job = Promise.withResolvers();
    worker.job = job;
    child.send(message, (error) => {
      if (error && worker.job === job) child.kill('SIGKILL');
    });
    return { reply: await job.promise, timedOut };
  } finally {
    clearTimeout(timer);
    worker.job = undefined;
    if (child.connected && !child.killed) {
      if (++worker.jobs === MAX_JOBS) child.disconnect();
      else worker.idle = setTimeout(() => child.disconnect(), IDLE_MS).unref();
      child.channel?.unref();
      child.unref();
    }
  }
}

// The page's Tailwind stylesheet, or nothing: then the viewer builds it in the browser, as before
// stylesheets were stored. A failure, a lost child or a slow build never fails the publish.
async function buildStyles(source, page) {
  if (page.error || page.tooLarge || deepPages.has(page) || !buildsStylesheet(source)) return;
  try {
    const { reply, timedOut } = await ask({ tailwind: source }, performance.now() + STYLES_MS);
    if (!timedOut && typeof reply?.tw?.css === 'string' && Array.isArray(reply.tw.known)) page.tw = reply.tw;
  } catch {}
}

// A publish also builds the page's stylesheet. A view keeps a stored page as it was published.
function compile(source, by) {
  if (waiting >= MAX_WAITING[by]) {
    throw new ApiError(429, 'The React compiler is busy. Try again in a moment.', 'too_many_requests', 2);
  }
  waiting++;
  const work = queue.then(async () => {
    const page = await runCompiler(source);
    if (by === 'publish') {
      await buildStyles(source, page);
      styled.set(page, Promise.resolve(page));
    }
    return page;
  });
  queue = work.catch(() => {});
  return work.finally(() => { waiting--; });
}

// A publish of a revision that a view compiled has had no stylesheet built: build it once, in the
// same queue and under the same limit as compiles. With the queue full, this publish goes without
// one, as before stylesheets were stored, and a later publish tries again.
function addStyles(source, revision, page) {
  if (styled.has(page)) return styled.get(page);
  if (waiting >= MAX_WAITING.publish) return Promise.resolve(page);
  waiting++;
  const work = queue.then(async () => {
    await buildStyles(source, page);
    const cached = pages.get(revision);
    if (page.tw && cached?.page === page) {
      const bytes = Buffer.byteLength(JSON.stringify(page), 'utf16le');
      cacheBytes += bytes - cached.bytes;
      cached.bytes = bytes;
      evict();
    }
    return page;
  }).finally(() => { waiting--; });
  queue = work.catch(() => {});
  styled.set(page, work);
  return work;
}

// Stored pages carry the program in an inert JSON block. A pin can use it only if its source
// matches. Legacy pages and older pins compile on first open and share the same bounded cache.
// `readStored` is given for a view, not for a publish.
// A new publish is held to MAX_DEPTH, the same on a cold or a warm compiler. A view compiles what is
// already stored as before, so a pin or an older page keeps working.
export async function getReactPage(source, revision, readStored) {
  let page = await readOrCompileReactPage(source, revision, readStored);
  // A view may have cached a stored program, which nobody measured. Measure it for a publish.
  if (!readStored && !page.tooLarge && !measured.has(page)) page = await measure(source, revision);
  if (!readStored && !page.tooLarge) page = await addStyles(source.toString(), revision, page);
  // Checked first, so a deep publish gets the same answer whether the compiler overflowed or not.
  if (!readStored && deepPages.has(page)) {
    throw new ApiError(422, `This React page is nested more than ${MAX_DEPTH} levels deep. Flatten it, or build it as a site and publish its output as a zip.`, 'react_compiler_limit');
  }
  if (page.tooLarge) throw compilerLimit();
  return page;
}

// One measuring compile per revision, shared by publishes that arrive together. Its page has the same
// program as the stored one, so it takes that one's place in the cache; a failed compile leaves the
// stored program for views.
function measure(source, revision) {
  if (measuring.has(revision)) return measuring.get(revision);
  const work = compile(source.toString(), 'publish').then((page) => {
    const cached = pages.get(revision);
    if (!page.tooLarge && cached && !measured.has(cached.page)) {
      const bytes = Buffer.byteLength(JSON.stringify(page), 'utf16le');
      cacheBytes += bytes - cached.bytes;
      pages.set(revision, { page, bytes });
      evict();
    }
    return page;
  }).finally(() => measuring.delete(revision));
  measuring.set(revision, work);
  return work;
}

function evict() {
  while (cacheBytes > MAX_CACHE_BYTES || pages.size > 256) {
    const oldest = pages.keys().next().value;
    cacheBytes -= pages.get(oldest).bytes;
    pages.delete(oldest);
  }
}

function compilerLimit() {
  return new ApiError(422, 'This React page exceeded the compiler limits. Build it as a site and publish its output as a zip.', 'react_compiler_limit');
}

function readOrCompileReactPage(source, revision, readStored) {
  const cached = pages.get(revision);
  if (cached) {
    pages.delete(revision);
    pages.set(revision, cached);
    return Promise.resolve(cached.page);
  }
  if (pending.has(revision)) return pending.get(revision);
  const work = (async () => {
    const page = await readStored?.() ?? await compile(source.toString(), readStored ? 'view' : 'publish');
    const bytes = Buffer.byteLength(JSON.stringify(page), 'utf16le');
    if (bytes <= MAX_CACHE_BYTES) {
      pages.set(revision, { page, bytes });
      cacheBytes += bytes;
      evict();
    }
    return page;
  })().finally(() => pending.delete(revision));
  pending.set(revision, work);
  return work;
}

const CDN = 'https://esm.sh/';
const packages = {
  __proto__: null,
  recharts: CDN + 'recharts@2.15.0?external=react,react-dom',
  'lucide-react': CDN + 'lucide-react@0.462.0?external=react',
};

export function reactPageImports(page, runtimes, base) {
  const imports = { __proto__: null, ...runtimes };
  const warnings = [];
  const outside = new Map();
  const seen = new Set(Object.keys(runtimes));
  const origin = new URL(base).origin;
  const scopes = { [CDN]: { __proto__: null } };
  // esm.sh sometimes emits an absolute React import even inside a package marked external.
  // Match its pinned React URLs within CDN modules. Explicit URLs in the upload stay as written.
  for (const [name, target] of Object.entries({
    'react@18.3.1': runtimes.react,
    'react@18.3.1/es2022/react.mjs': runtimes.react,
    'react@18.3.1/jsx-runtime': runtimes['react/jsx-runtime'],
    'react@18.3.1/es2022/jsx-runtime.mjs': runtimes['react/jsx-runtime'],
    'react-dom@18.3.1': runtimes['react-dom'],
    'react-dom@18.3.1/es2022/react-dom.mjs': runtimes['react-dom'],
    'react-dom@18.3.1/client': runtimes['react-dom/client'],
    'react-dom@18.3.1/es2022/client.mjs': runtimes['react-dom/client'],
  })) scopes[CDN][CDN + name] = target;

  // `problem` is why the page cannot be shown at all. A warning can be only a notice.
  let problem = page.error && lineMessage(page.error.message, page.error.line);
  const unfit = ({ name, line, dynamic }) => !dynamic && (projectAlias(name) || /^\.{1,2}\//.test(name)) && lineMessage(importMessage(name), line);
  for (const item of page.imports ?? []) problem ||= unfit(item) || '';
  if (page.error) warnings.push(lineMessage(page.error.message, page.error.line));
  for (const { name, target, line, dynamic } of page.imports ?? []) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (projectAlias(name)) {
      if (!dynamic) warnings.push(lineMessage(importMessage(name), line));
      continue;
    }
    let url = name;
    if (target !== name) imports[target] = name;
    else if (!/^(?:[./]|[a-z][a-z\d+.-]*:)/i.test(name)) {
      url = packages[name] ?? `${CDN}${name}?external=react,react-dom`;
      imports[name] = url;
    }
    const address = URL.canParse(url, base) && new URL(url, base);
    if (address && ['https:', 'http:'].includes(address.protocol) && address.origin !== origin) {
      outside.set(address.href, { name, host: address.host });
    }
  }
  for (const url of outside.keys()) warnings.push(`This React page loads ${url}.`);
  // It is kept in the record, which every list reads, and it can quote a name of any length.
  return { map: { imports, scopes }, warnings, problem: problem ? problem.slice(0, 300) : undefined, loads: [...outside.values()] };
}

// Script elements are raw text, even with a JSON type. Keep HTML delimiters out of that text.
export function scriptJson(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}
