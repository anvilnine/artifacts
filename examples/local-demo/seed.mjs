// Runs inside the demo container. Adds the sample files once, then prints where to look.
import crypto from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import AdmZip from 'adm-zip';

const server = 'http://127.0.0.1:3000';
const stateFile = '/data/demo.json';
const here = new URL('./', import.meta.url);

async function call(method, path, body) {
  const zip = Buffer.isBuffer(body);
  const res = await fetch(server + path, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.ARTIFACTS_API_KEY}`,
      ...(body && { 'Content-Type': zip ? 'application/zip' : 'application/json' }),
    },
    body: zip || !body ? body : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(`${method} ${path}: ${res.status} ${data.error}`), { status: res.status });
  return data;
}

// A run stopped halfway through a write must not leave half a file.
async function save(state) {
  await writeFile(`${stateFile}.new`, JSON.stringify(state), { mode: 0o600 });
  await rename(`${stateFile}.new`, stateFile);
}

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    if (await fetch(`${server}/healthz`).then((res) => res.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('The server did not start.');
}

async function seed(state) {
  // A run that stopped halfway left some of these behind.
  const existing = new Set((await call('GET', '/api/artifacts')).map((file) => file.slug));
  const project = 'Demo';

  if (!existing.has('pickup-notes')) {
    const content = await readFile(new URL('pickup-notes.md', here), 'utf8');
    await call('POST', '/api/artifacts', { slug: 'pickup-notes', title: 'Pickup notes', type: 'md', project, content });
  }
  if (!existing.has('paper-boats')) {
    const zip = new AdmZip();
    zip.addLocalFolder(new URL('../playwright-report/shop', here).pathname);
    await call('POST', `/api/artifacts/zip?slug=paper-boats&title=Paper+boats&project=${project}`, zip.toBuffer());
  }

  const first = await readFile(new URL('../private-handoff/print-queue.html', here), 'utf8');
  if (!existing.has('print-queue')) {
    await call('POST', '/api/artifacts', { slug: 'print-queue', title: 'Print queue', type: 'html', project, content: first });
  }
  if (!(await call('GET', '/api/artifacts/print-queue/pins')).pins.length) {
    // Saving the first draft again gives its revision, also when an earlier run stopped here.
    const { revision } = await call('PUT', '/api/artifacts/print-queue', { type: 'html', content: first });
    await call('POST', '/api/artifacts/print-queue/pins', { expectedRevision: revision });
  }
  await call('PUT', '/api/artifacts/print-queue', { type: 'html', content: first.replace('16:00', '16:30') });

  state.seeded = true;
  await save(state);
}

const link = (slug) => call('GET', `/api/artifacts/${slug}/link`).then((file) => file.url, () => 'no longer there');

await waitForServer();
const stored = await readFile(stateFile, 'utf8').catch(() => null);
let state;
try {
  state = JSON.parse(stored);
} catch {
  console.error(`The demo's own record, ${stateFile}, is damaged. The server and its files still work.
To start over, remove the demo: bash examples/local-demo/demo.sh down`);
  process.exit(1);
}
if (!state) {
  state = { password: crypto.randomBytes(9).toString('hex') };
  await save(state);
}
const login = { username: 'demo', password: state.password };
if (!state.seeded) {
  await call('POST', '/api/auth/setup', login).catch((err) => { if (err.status !== 409) throw err; });
  await seed(state);
}
const password = await call('POST', '/api/auth/login', login).then(() => state.password, () => 'the one you chose');
const pins = await call('GET', '/api/artifacts/print-queue/pins').then((list) => list.pins, () => []);

console.log(`
Dashboard      ${process.env.BASE_URL}
               user demo, password ${password}

Private link   ${await link('print-queue')}
               the current draft of a page
Pin            ${pins[0]?.url ?? 'no longer there'}
               the draft before it${pins[0] ? `, until ${pins[0].expiresAt.slice(0, 10)}` : ''}

Markdown       ${await link('pickup-notes')}
Zipped site    ${await link('paper-boats')}

Open the links in a private window to see what a visitor sees.
Remove the demo and everything in it: bash examples/local-demo/demo.sh down
`);
