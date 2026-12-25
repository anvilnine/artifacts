#!/usr/bin/env node
// How long from starting the server to its first good /healthz, and what the first real request
// after that costs. Not a test: nothing here passes or fails.
//
//   node scripts/measure-start.mjs                      this checkout, on this machine
//   node scripts/measure-start.mjs --image NAME         a built image, 0.25 CPU and 1 GiB
//   options: --runs 10  --filled 500  --s3-delay 20  --cases local-empty,s3-filled  --root DIR
//
// "filled" is a data folder with that many pages. "s3" is a small stand-in in this process that
// waits --s3-delay ms before each answer, like a bucket in the same region.

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const HERE = fileURLToPath(new URL('..', import.meta.url));

const { values: options } = parseArgs({
  options: {
    image: { type: 'string' },
    root: { type: 'string', default: HERE },
    runs: { type: 'string', default: '10' },
    filled: { type: 'string', default: '500' },
    's3-delay': { type: 'string', default: '20' },
    cases: { type: 'string', default: 'local-empty,local-filled,s3-empty,s3-filled' },
  },
});
const RUNS = Number(options.runs);
const FILLED = Number(options.filled);
const DELAY = Number(options['s3-delay']);
const LIMITS = ['--cpus=0.25', '--memory=1g'];
const KEY = 'measure-key';
const SERVER_ENV = {
  ARTIFACTS_API_KEY: KEY,
  ARTIFACTS_ADMIN_USERNAME: 'measure-admin',
  ARTIFACTS_ADMIN_PASSWORD: 'measure-admin-password',
};

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

// One request on a new connection. Resolves to the status, or 0 when nothing answered.
function request(port, { method = 'GET', route, headers = {}, body }) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: route, headers, agent: false, timeout: 30_000 }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(0));
    req.end(body);
  });
}

async function healthy(port, alive = () => true) {
  const deadline = Date.now() + 60_000;
  while ((await request(port, { route: '/healthz' })) !== 200) {
    if (!alive() || Date.now() > deadline) throw new Error('the server did not answer /healthz');
    await sleep(5);
  }
}

// Only what the server asks of a bucket: PUT, GET, HEAD, DELETE and ListObjectsV2.
function fakeS3() {
  const objects = new Map();
  const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    await sleep(DELAY);
    const url = new URL(req.url, 'http://s3');
    const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'));
    if (url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') || '';
      const delimiter = url.searchParams.get('delimiter');
      const keys = [];
      const folders = new Set();
      for (const name of objects.keys()) {
        if (!name.startsWith(prefix)) continue;
        const rest = name.slice(prefix.length);
        if (delimiter && rest.includes(delimiter)) folders.add(prefix + rest.split(delimiter)[0] + delimiter);
        else keys.push(name);
      }
      res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${
        keys.map((name) => `<Contents><Key>${escape(name)}</Key></Contents>`).join('')}${
        [...folders].map((name) => `<CommonPrefixes><Prefix>${escape(name)}</Prefix></CommonPrefixes>`).join('')}</ListBucketResult>`);
      return;
    }
    if (req.method === 'PUT') {
      objects.set(key, Buffer.concat(chunks));
      return res.end();
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      res.statusCode = 204;
      return res.end();
    }
    const body = objects.get(key);
    if (body === undefined) {
      res.statusCode = 404;
      return res.end();
    }
    res.setHeader('ETag', `"${crypto.createHash('md5').update(body).digest('hex')}"`);
    res.setHeader('Content-Length', body.length);
    res.setHeader('Last-Modified', new Date(0).toUTCString());
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  return { objects, server };
}

// A data folder as this server writes it: two real publishes, then copies of the first.
async function makeSeed(dir) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: options.root,
    env: { PATH: process.env.PATH, PORT: String(port), DATA_DIR: dir, ...SERVER_ENV },
    stdio: 'ignore',
  });
  try {
    await healthy(port, () => child.exitCode === null);
    const publish = async (slug, type, content) => {
      const status = await request(port, {
        method: 'POST',
        route: '/api/artifacts',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, type, content, visibility: 'public' }),
      });
      if (status !== 201) throw new Error(`seeding answered ${status}`);
    };
    await publish('page-html', 'html', '<!doctype html><title>Page</title><h1>Page</h1>');
    await publish('page-md', 'md', '# Page\n\nSome *text* and a [link](https://example.com).');
  } finally {
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
  }
  const artifacts = path.join(dir, 'artifacts');
  const meta = await readFile(path.join(artifacts, 'page-html', 'meta.json'), 'utf8');
  for (let i = 2; i < FILLED; i++) {
    const slug = `copy-${i}`;
    await cp(path.join(artifacts, 'page-html'), path.join(artifacts, slug), { recursive: true });
    await writeFile(path.join(artifacts, slug, 'meta.json'), meta.replaceAll('page-html', slug));
  }
}

async function loadObjects(dir, objects, prefix = '') {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await loadObjects(path.join(dir, entry.name), objects, `${prefix}${entry.name}/`);
    else objects.set(prefix + entry.name, await readFile(path.join(dir, entry.name)));
  }
}

const TARGETS = {
  'html page': { route: '/a/page-html' },
  'markdown page': { route: '/a/page-md' },
  dashboard: { route: '/' },
  'MCP tools/list': {
    method: 'POST',
    route: '/mcp',
    headers: {
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  },
};

// Start once. Returns ms to the first good /healthz, then ms for the target request.
async function startOnce({ env, seed, target, command }) {
  const port = await freePort();
  let started;
  let stop;
  let alive = () => true;
  let dataDir;
  if (options.image) {
    const flags = Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]);
    const { stdout } = await run('docker', ['create', ...LIMITS, '--add-host', 'host.docker.internal:host-gateway',
      '-p', `127.0.0.1:${port}:3000`, ...flags, options.image, ...(command ? ['node', '-e', command] : [])]);
    const id = stdout.trim();
    stop = () => run('docker', ['rm', '-f', '-v', id]);
    try {
      if (seed) await run('docker', ['cp', `${seed}/.`, `${id}:/data`]);
      started = performance.now();
      await run('docker', ['start', id]);
    } catch (err) {
      await stop();
      throw err;
    }
  } else {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'measure-data-'));
    if (seed) await cp(seed, dataDir, { recursive: true });
    started = performance.now();
    const child = spawn(process.execPath, command ? ['-e', command] : ['server.js'], {
      cwd: options.root,
      env: { PATH: process.env.PATH, ...env, PORT: String(port), DATA_DIR: dataDir },
      stdio: 'ignore',
    });
    alive = () => child.exitCode === null;
    stop = async () => {
      if (child.exitCode === null) {
        child.kill();
        await new Promise((resolve) => child.once('exit', resolve));
      }
      await rm(dataDir, { recursive: true, force: true });
    };
  }
  try {
    await healthy(port, alive);
    const ready = performance.now() - started;
    if (!target) return { ready };
    const asked = performance.now();
    const status = await request(port, TARGETS[target]);
    if (status !== 200) throw new Error(`${target} answered ${status}`);
    return { ready, first: performance.now() - asked };
  } finally {
    await stop();
  }
}

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const show = (list) => `${Math.round(median(list))} | ${Math.round(Math.max(...list))}`;

const work = await mkdtemp(path.join(os.tmpdir(), 'measure-'));
const s3 = fakeS3();
try {
  const seed = path.join(work, 'seed');
  await mkdir(seed);
  await makeSeed(seed);
  await new Promise((resolve) => s3.server.listen(0, '127.0.0.1', resolve));
  const s3Env = {
    STORAGE_BACKEND: 's3',
    S3_ENDPOINT: `http://${options.image ? 'host.docker.internal' : '127.0.0.1'}:${s3.server.address().port}`,
    S3_BUCKET: 'measure',
    S3_ACCESS_KEY_ID: 'measure',
    S3_SECRET_ACCESS_KEY: 'measure',
  };

  console.log(`${options.image ? `image ${options.image}, ${LIMITS.join(' ')}` : `${options.root} on this machine`}, ` +
    `node ${process.version} on the host, ${RUNS} starts per row, ${FILLED} pages when filled, s3 delay ${DELAY} ms\n`);

  const listen = `require('node:http').createServer((q, r) => r.end('ok')).listen(Number(process.env.PORT || 3000))`;
  const bare = [];
  for (let i = 0; i < RUNS; i++) bare.push((await startOnce({ env: {}, command: listen })).ready);
  console.log(`bare Node server, nothing of ours (ms, median | slowest): ${show(bare)}\n`);

  console.log('| case | ready: median | slowest | first request | median | slowest |');
  console.log('| --- | --- | --- | --- | --- | --- |');
  for (const name of options.cases.split(',')) {
    const [backend, fill] = name.split('-');
    const ready = [];
    const rows = [];
    for (const target of Object.keys(TARGETS)) {
      const first = [];
      for (let i = 0; i < RUNS; i++) {
        // The stand-in bucket goes back to its starting state before every start.
        if (backend === 's3') {
          s3.objects.clear();
          if (fill === 'filled') await loadObjects(path.join(seed, 'artifacts'), s3.objects);
          else for (const page of ['page-html', 'page-md']) await loadObjects(path.join(seed, 'artifacts', page), s3.objects, `${page}/`);
        }
        // "empty" holds only the two pages that get asked for, and no account yet.
        let from = backend === 'local' ? seed : undefined;
        if (backend === 'local' && fill === 'empty') {
          from = path.join(work, 'empty');
          for (const page of ['page-html', 'page-md']) {
            await cp(path.join(seed, 'artifacts', page), path.join(from, 'artifacts', page), { recursive: true });
          }
        }
        const result = await startOnce({ env: { ...SERVER_ENV, ...(backend === 's3' ? s3Env : {}) }, seed: from, target });
        ready.push(result.ready);
        first.push(result.first);
      }
      rows.push([target, first]);
    }
    for (const [target, first] of rows) {
      console.log(`| ${name} | ${Math.round(median(ready))} | ${Math.round(Math.max(...ready))} | ${target} | ${show(first)} |`);
    }
  }
} finally {
  s3.server.close();
  await rm(work, { recursive: true, force: true });
}
