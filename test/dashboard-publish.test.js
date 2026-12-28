// Another name is right for a taken address only. After any other refusal it would leave a second copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('an upload is sent again under another name only when its name is taken', async () => {
  const script = await readFile(new URL('../public/dashboard/publish.js', import.meta.url), 'utf8');
  const code = /async function publishSpec\([^]*?\n\}\n/.exec(script)[0];
  async function slugsSent(refusal) {
    const sent = [];
    const sendSpec = async (spec, slug) => (sent.push(slug), sent.length > 1 ? { ok: true, status: 201, data: {} } : { ok: false, status: 409, data: refusal });
    const publishSpec = new Function('sendSpec', 'bySlug', 'PUBLISHED_NOW', 'replaceInstead', 'loadData', 'renderAll', `${code}; return publishSpec;`)(sendSpec, () => undefined, new Set(), assert.fail, async () => true, () => {});
    await publishSpec({ slug: 'plan', autoSlug: true });
    return sent;
  }
  for (const refusal of [{}, { code: 'no_room_files' }, { code: 'record_damaged' }, { code: 'rename_unfinished' }, { code: 'content_changed' }]) {
    assert.deepEqual(await slugsSent(refusal), ['plan'], JSON.stringify(refusal));
  }
  const [first, second, ...more] = await slugsSent({ code: 'name_taken' });
  assert.deepEqual([first, more], ['plan', []]);
  assert.match(second, /^plan-[a-z0-9]+$/);
});

// The noter of server errors once dropped the sixth argument, the upload's id, and every retry made a second file.
test('the noter of server errors hands an upload every argument', async () => {
  const script = await readFile(new URL('../public/dashboard/start.js', import.meta.url), 'utf8');
  const code = /upload = async function uploadNoted\([^]*?\n\};\n/.exec(script)[0];
  let got;
  const noted = new Function('uploadBase', 'noteError', `let upload; ${code}; return upload;`)(async (...args) => (got = args, { status: 201, data: {} }), () => {});
  await noted(1, 2, 3, 4, 5, 6);
  assert.deepEqual(got, [1, 2, 3, 4, 5, 6]);
});

// Every server error counts as "not confirmed", which hid why a full storage refused, and what to do.
test('a storage that refused says so, in words for whoever can act on it', async () => {
  const base = await readFile(new URL('../public/dashboard/base.js', import.meta.url), 'utf8');
  const start = await readFile(new URL('../public/dashboard/start.js', import.meta.url), 'utf8');
  const words = /const errText = [^]*?\nconst storageText = [^]*?;\n/.exec(base)[0];
  const problem = /function problemOf\([^]*?\n\}\n/.exec(start)[0];
  const said = (hosted) => new Function('hosted', 'S', 'UNCONFIRMED', `${words}${problem}; return problemOf;`)(() => hosted, { cfg: {} }, 'not confirmed')(
    { ok: false, status: 507, unsure: true, data: { code: 'storage_refused', error: 'The storage of this server refused the change.' } }, { name: 'plan.html' });
  assert.equal(said(false).text, 'The storage of this server refused the change.');
  assert.match(said(true).text, /^Too much was saved in one day/);
  for (const hosted of [true, false]) assert.equal(said(hosted).actions[0].label, 'Check the library');
});

// Use the same project tree and drop targets as the dashboard.
function libraryCode(script) {
  return /const parentOf = [^]*?function takeFiles\([^]*?\n\}\n/.exec(script)[0];
}

// The first upload can move or go to Trash while the rest of the batch is still on the way.
test('finishing a batch keeps newer library changes', async () => {
  const script = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const code = libraryCode(script);
  const S = { loaded: true, projectsApi: true, localFolders: new Set(), pendingDeletes: new Map(), rank: new Map(), rankSeq: 0, sel: new Set() };
  const fresh = { version: 0, waiting: new Map() };
  const first = { slug: 'first', updatedAt: '1', project: 'Old' };
  const second = { slug: 'second', updatedAt: '2', project: 'Old' };
  const moved = { ...first, updatedAt: '3', project: 'New' };
  const published = (row) => ({ slug: row.slug, row, libraryVersion: fresh.version });
  let files = [first, second];
  const api = async (_, url) => ({ ok: true, data: url === '/api/artifacts' ? files : [] });
  const { takeFiles, loadData } = new Function('S', 'FRESH', 'api', 'latestStamp',
    code + 'return { takeFiles, loadData };')(S, fresh, api, (row) => row === first ? moved.updatedAt : row.updatedAt);

  takeFiles([first]);
  const saved = published(first);
  files = [moved, second];
  await loadData(false, { published: [saved, published(second)] });
  assert.deepEqual(S.items, [moved, second]);

  const update = published(moved);
  takeFiles([]);
  files = [second];
  await loadData(false, { published: [update, published(second)] });
  assert.deepEqual(S.items, [second]);
});

// An answer that arrives after a refresh and a move to Trash must not put the file back.
test('a late publish answer leaves a file moved to Trash meanwhile', async () => {
  const source = (name) => readFile(new URL(`../public/dashboard/${name}`, import.meta.url), 'utf8');
  const [library, publish, start] = await Promise.all(['library.js', 'publish.js', 'start.js'].map(source));
  const code = libraryCode(library)
    + /function sending\([^]*?\n\}\n/.exec(publish)[0] + /function arrived\([^]*?\n\}\n/.exec(start)[0];
  const S = { loaded: true, projectsApi: true, localFolders: new Set(), pendingDeletes: new Map(), rank: new Map(), rankSeq: 0, sel: new Set() };
  const fresh = { version: 0, waiting: new Map() };
  const late = { slug: 'late', updatedAt: '1' };
  const other = { slug: 'other', updatedAt: '1' };
  let files = [other];
  const api = async (_, url) => ({ ok: true, data: url === '/api/artifacts' ? files : [] });
  const { takeFiles, loadData, sending, arrived } = new Function('S', 'FRESH', 'api', 'latestStamp', 'newUploadId', 'PUBLISHED_NOW', 'looksBlank', 'settleDraft',
    code + 'return { takeFiles, loadData, sending, arrived };')(S, fresh, api, (row) => row.updatedAt, () => 'id', new Set(), () => false, () => {});

  takeFiles([other]);
  const job = { spec: { type: 'html', fields: {} } };
  sending(job.spec, 'late');
  // The server saved it; a refresh shows it, then it goes to Trash before the answer arrives.
  takeFiles([late, other]);
  files = [other];
  takeFiles([other]);
  arrived(job, { data: { slug: 'late', row: late } });
  await loadData(false, { published: [job] });
  assert.deepEqual(S.items, [other]);
});

// Dropping a file on the old path would create the renamed project again.
test('a publish removes a project renamed in another tab from the drop targets', async () => {
  const script = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const code = libraryCode(script);
  const S = { loaded: true, projectsApi: true, localFolders: new Set(), pendingDeletes: new Map(), rank: new Map(), rankSeq: 0, sel: new Set() };
  const fresh = { version: 0, waiting: new Map() };
  const original = { slug: 'report', project: 'Folder' };
  const row = { slug: 'draft', updatedAt: '1' };
  const registry = [{ path: 'Renamed', count: 1, descendants: 1 }];
  const api = async (_, url) => ({ ok: true, data: {
    '/api/projects': registry,
    '/api/artifacts': [row, { ...original, project: 'Renamed' }],
    '/api/trash': [],
  }[url] });
  const { takeFiles, loadData, allPaths } = new Function('S', 'FRESH', 'api', 'latestStamp',
    code + 'return { takeFiles, loadData, allPaths };')(S, fresh, api, (a) => a.updatedAt);
  S.registry = new Set(['Folder']);
  takeFiles([original]);
  await loadData(false, { published: [{ slug: row.slug, row, libraryVersion: fresh.version }] });
  assert.deepEqual(allPaths(), ['Renamed']);
  assert.equal(S.projects.get('Renamed').descendants, 1);
});
