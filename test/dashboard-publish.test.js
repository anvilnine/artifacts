// Another name is right for a taken address only. After any other refusal it would leave a second copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const publish = await readFile(new URL('../public/dashboard/publish.js', import.meta.url), 'utf8');
function publisher(globals) {
  const code = /async function publishSpec\([^]*?\n\}\n/.exec(publish)[0];
  const compare = /async function sameContent\([^]*?\n\}\n/.exec(publish)[0];
  return new Function('RUN', 'PUBLISHED_NOW', 'APP_TYPES', ...Object.keys(globals),
    `${compare}\n${code}; return publishSpec;`)({}, new Set(), new Set(), ...Object.values(globals));
}

test('an upload is sent again under another name only when its name is taken', async () => {
  async function slugsSent(refusal) {
    const sent = [];
    const sendSpec = async (spec, slug) => (sent.push(slug), sent.length > 1 ? { ok: true, status: 201, data: {} } : { ok: false, status: 409, data: refusal });
    const publishSpec = publisher({ sendSpec, bySlug: () => undefined, replaceInstead: assert.fail, loadData: async () => true, renderAll() {} });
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

// A stale list can silently publish a copy or ask to update a file that was deleted.
test('a batch rechecks names added or deleted in another tab', async () => {
  const live = new Map(['first', 'second', 'gone', 'changed'].map((slug) => [slug, { slug, type: 'md', updatedAt: 'before' }]));
  let list = new Map(live), reads = 0;
  const sent = [];
  const sendSpec = async (_, slug) => {
    sent.push(slug);
    return live.has(slug) ? { ok: false, status: 409, data: { code: 'name_taken' } } : { ok: true, data: { slug } };
  };
  const loadData = async () => { reads++; list = new Map(live); return true; };
  const publishSpec = publisher({
    bySlug: (slug) => list.get(slug), sendSpec, loadData, renderAll() {}, canFollow: () => true, sentLinks: () => 0,
    api: async (_, url) => ({ ok: live.has(url.split('/')[3]), data: live.get(url.split('/')[3]) }),
    csrfHeader: () => ({}), isBinary: () => false, contentOf: (spec) => spec.content,
    fetch: async (url) => live.has(url.split('/')[3]) ? new Response('old') : new Response(null, { status: 404 }),
  });
  const drop = (slug) => publishSpec({ slug, type: 'md', content: 'edited', autoSlug: true }, null, false);
  for (const slug of ['first', 'second']) assert.equal((await drop(slug)).conflict.slug, slug);
  assert.equal(reads, 1);
  live.set('late', { slug: 'late', type: 'md' });
  assert.equal((await drop('late')).conflict.slug, 'late');
  assert.deepEqual(sent, ['late']);
  assert.equal(reads, 2);
  live.delete('gone');
  assert.equal((await drop('gone')).data.slug, 'gone');
  assert.deepEqual(sent, ['late', 'gone']);
  assert.equal(reads, 3);
  live.set('changed', { slug: 'changed', type: 'md', updatedAt: 'after', contentUpdatedAt: 'after' });
  const spec = { slug: 'changed', type: 'md', content: 'edited', autoSlug: true };
  await publishSpec(spec, null, false);
  assert.equal(spec.seen, 'after');
});

// A failed list read once made the next file skip its freed address and publish under a random name.
test('a batch tries a freed name after a failed list read', async () => {
  const live = new Map(['first', 'second', 'retitled', 'freed'].map((slug) => [slug, { slug, type: 'md', updatedAt: 'before' }]));
  let list = new Map(live), offline = false;
  const sent = [];
  const sendSpec = async (_, slug) => {
    sent.push(slug);
    return live.has(slug) ? { ok: false, status: 409, data: { code: 'name_taken' } } : { ok: true, data: { slug } };
  };
  const loadData = async () => { if (offline) return false; list = new Map(live); return true; };
  const publishSpec = publisher({
    bySlug: (slug) => list.get(slug), sendSpec, loadData, renderAll() {}, canFollow: () => true, sentLinks: () => 0,
    api: async (_, url) => ({ ok: live.has(url.split('/')[3]), data: live.get(url.split('/')[3]) }),
    csrfHeader: () => ({}), isBinary: () => false, contentOf: (spec) => spec.content,
    fetch: async (url) => live.has(url.split('/')[3]) ? new Response('old') : new Response(null, { status: 404 }),
    document: { body: { dataset: { state: 'app' } } },
  });
  const drop = (slug) => publishSpec({ slug, type: 'md', content: 'edited', autoSlug: true }, null, false);
  assert.equal((await drop('first')).conflict.slug, 'first');
  // After the first question another tab deletes "freed" and retitles "retitled".
  live.delete('freed');
  live.set('retitled', { slug: 'retitled', type: 'md', updatedAt: 'after' });
  offline = true;
  assert.equal((await drop('retitled')).status, 0);
  offline = false;
  assert.equal((await drop('freed')).data.slug, 'freed');
  assert.deepEqual(sent, ['freed']);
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

test('a full batch notices a slot freed during a name check and keeps unconfirmed uploads and retries', async () => {
  const script = await readFile(new URL('../public/dashboard/start.js', import.meta.url), 'utf8');
  const code = /async function drainRun\([^]*?\n\}\n/.exec(script)[0];
  const jobs = ['first', 'new', 'live', 'second', 'unconfirmed'].map(slug => ({
    spec: { slug, file: {}, autoSlug: true }, state: 'wait',
  }));
  jobs[4].spec.unsure = true;
  let files = 100;
  const sent = [];
  const sendJob = async ({ spec }) => {
    sent.push(spec.slug);
    if (spec.slug === 'live') {
      files--;
      return { ok: false, status: 409, data: { code: 'name_taken' } };
    }
    return { ok: false, status: 409, data: { code: 'no_room_files' } };
  };
  const api = async () => ({ data: { limits: { files, limitFiles: 100 } } });
  // Another tab filled the last slot with "live" after the dashboard read the list.
  let refreshed = false;
  const loadData = async () => (refreshed = true);
  const drain = new Function('RUN', 'document', 'api', 'sendJob', 'bySlug', 'PUBLISHED_NOW', 'showFailure', 'finishRun', 'loadData', 'renderAll', `${code}; return drainRun;`)(
    { jobs }, { body: { dataset: { state: 'app' } } }, api, sendJob, slug => refreshed && slug === 'live', new Set(), () => {}, () => {}, loadData, () => {});
  await drain(false);
  assert.deepEqual(sent, ['first', 'live', 'second', 'unconfirmed']);
  assert.equal(jobs[1].state, 'err');
  jobs[1].state = 'wait';
  await drain(false);
  assert.deepEqual(sent, ['first', 'live', 'second', 'unconfirmed', 'new']);
});

const startScript = await readFile(new URL('../public/dashboard/start.js', import.meta.url), 'utf8');
const libraryScript = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
const loadScript = libraryScript.slice(libraryScript.indexOf('let lastList = null;'), libraryScript.indexOf('// Where the person was'));
const finishScript = /async function finishRun\([^]*?\n\}\n/.exec(startScript)[0];

// Hold the last HTTP response so the older list has not touched the cache yet.
function delayedList(jobs) {
  const RUN = { jobs, revision: 0, landing: [] };
  const S = { user: 'one', loaded: true, cfg: {}, items: [], pendingDeletes: new Set(), rank: new Map(), rankSeq: 0, sel: new Set() };
  const held = Promise.withResolvers(), started = Promise.withResolvers();
  const rows = [], titles = [];
  let reads = 0, cards = [];
  const helpers = {
    RUN, S, document: { body: { dataset: { state: 'app' } } }, esc: String,
    PUBLISHED_NOW: new Set(), settleDraft() {},
    FRESH: { waiting: new Map() }, deriveProjects() {}, offline() {}, toast() {},
    changeQueue: null, csrfHeader: () => ({}), fetch: async () => Response.json(S.reply), ts: Date.parse,
    mergeRows(rows) {
      if (S.holdArrivals) helpers.FRESH.waiting = new Map(rows.map((a) => [a.slug, a]));
      else S.items = rows;
    },
    bySlug: (slug) => S.items.find((a) => a.slug === slug),
    takeRegistry(data) { S.registry = data; },
    async api(_, path) {
      if (path.startsWith('/api/uploads?')) return { ok: true, status: 200, data: { state: 'absent' } };
      if (path === '/api/trash') {
        if (reads === 1) { started.resolve(); return held.promise; }
        return { ok: true, data: [] };
      }
      if (path === '/api/projects') return { ok: true, data: [{ path: 'Team', access: S.access }] };
      reads++;
      if (S.failed) return { ok: false, status: 503 };
      const data = S.reply;
      return { ok: true, status: 200, tag: String(reads), data, text: JSON.stringify(data) };
    },
    renderAll() { cards = S.items.map((a) => a.slug); },
    $: () => ({ open: !S.closed, insertAdjacentHTML() {} }), runTitle: (t) => titles.push(t), setFoot() {}, qs() {},
    land() {}, flameSvg: '', nounOf: () => 'file', labelOf: (a) => a.title, liveWords: (_, url) => url,
    readyToast: (_, url) => { S.toastLink = url; },
    saySeveral() {}, loadsLine() {}, ic() {}, copyAllWords() {}, markSeen() {}, AUTO_PREVIEW_TYPES: new Set(),
    START: {}, staysBehind: async () => null, fillRow: (_, a, url) => rows.push([a.visibility, shareUrlFor(a, url)]),
    busy: () => () => {}, UNSURE: new Map(), keep() {}, showFailure(j, r) { j.absent = r.absent; j.unsure = r.unsure; },
    canonicalLink: (a) => a.slug, untouched: (a, sent) => a.contentUpdatedAt === sent.was,
  };
  const check = /async function checkUpload\([^]*?\n\}\n/.exec(startScript)[0];
  const look = /async function lookForUpload\([^]*?\n\}\n/.exec(publish)[0];
  const share = /function shareUrlFor\([^]*?\n\}\n/.exec(startScript)[0];
  const arrival = /function arrived\([^]*?\n\}\n/.exec(startScript)[0];
  const background = /async function lookAgain\([^]*?\n\}\n/.exec(libraryScript)[0];
  const actions = new Function(...Object.keys(helpers),
    [loadScript, finishScript, check, look, share, arrival, background,
      'return { finishRun, loadData, lookAgain, checkUpload, shareUrlFor, arrived, tag: () => lastList?.tag };'].join('\n'))(...Object.values(helpers));
  const { shareUrlFor } = actions;
  return { RUN, S, body: helpers.document.body, rows, titles, ...actions, started: started.promise,
    cards: () => cards, reads: () => reads, release: () => held.resolve({ ok: true, data: [{ slug: 'old' }] }) };
}

test('a late batch or replacement check cannot undo a newer selection, project access or cached list', async () => {
  for (const action of ['new batch', 'retry', 'replacement check', 'check during retry']) {
    const job = { state: 'err', spec: { sent: { id: 'test', slug: 'a', replacing: action === 'replacement check' && { was: 1 } } }, el: { contains: () => true } };
    const t = delayedList(action.includes('check') ? [job] : [{ state: 'done', slug: 'a' }]);
    t.S.reply = [{ slug: 'a', visibility: 'public', contentUpdatedAt: 1 }];
    const earlier = action.includes('check') ? t.checkUpload(job, {}) : t.finishRun();
    await t.started;
    if (action.includes('retry')) t.RUN.revision++;
    else t.RUN.jobs = [];
    t.S.reply = [{ slug: 'a', visibility: 'private', contentUpdatedAt: 1 }, { slug: 'c' }];
    t.S.access = 'shared';
    await t.loadData();
    const selected = t.S.items[1];
    t.S.sel.add('c');
    t.release();
    await earlier;
    assert.equal(t.S.items[0].visibility, 'private', action);
    assert.ok(t.S.sel.has('c'), action);
    assert.equal(t.S.items[1], selected, action);
    assert.equal(t.S.registry[0].access, 'shared');
    assert.equal(t.S.trashCount, 0);
    assert.equal(t.tag(), '2');
    assert.deepEqual(t.rows, []);
  }
});

test('a failed batch keeps the previous uploads if its own refresh fails', async () => {
  for (const [failed, form] of [[true, true], [true, false], [false, false]]) {
    const t = delayedList([{ state: 'done', slug: 'a' }]);
    t.S.reply = [{ slug: 'a' }];
    const previous = t.finishRun();
    t.RUN.jobs = form ? [] : [{ state: 'err' }, { state: 'err' }];
    t.S.failed = failed;
    await t.finishRun();
    t.release();
    await previous;
    assert.deepEqual(t.cards(), ['a']);
    assert.equal(t.tag(), failed ? '1' : '2');
    assert.deepEqual(t.titles, form ? [] : ['Nothing was published']);
    await t.finishRun();
    assert.equal(t.reads(), 2, 'a failure alone needs no extra read');
  }
});

test('a retry with a failed list read keeps the private link in either completion order', async () => {
  for (const earlierFirst of [true, false]) {
    const jobs = [
      { state: 'done', slug: 'a', spec: { fields: { visibility: 'public' } }, replaced: true, visibility: 'private', url: 'a?k=key' },
      { state: 'err', slug: 'b', spec: { fields: { visibility: 'public' } }, url: 'b' },
    ];
    const t = delayedList(jobs);
    t.S.items = [{ slug: 'a', visibility: 'public' }];
    t.S.reply = [{ slug: 'a', visibility: 'private' }];
    const earlier = t.finishRun();
    t.RUN.revision++;
    if (earlierFirst) { t.release(); await earlier; }
    jobs[1].state = 'done';
    t.S.failed = true;
    await t.finishRun();
    if (!earlierFirst) { t.release(); await earlier; }
    assert.deepEqual(t.rows, [['private', 'a?k=key'], ['public', 'b']]);
    assert.deepEqual(t.cards(), ['a']);
    assert.ok(t.RUN.refreshPending);
  }
});

test('a failed refresh keeps access confirmed after each upload, including changes from another tab', async () => {
  for (const [before, after] of [['public', 'password'], ['private', 'password'], ['password', 'public']]) {
    const jobs = [{ spec: {} }, { state: 'err', spec: {} }];
    const t = delayedList(jobs);
    t.arrived(jobs[0], { data: { slug: 'a', visibility: before, url: 'a?k=old' } });
    t.S.reply = [{ slug: 'a', visibility: after }, { slug: 'b', visibility: 'public' }];
    const first = t.finishRun();
    await t.started;
    t.RUN.revision++;
    t.release();
    await first;
    t.arrived(jobs[1], { data: { slug: 'b', visibility: 'private', url: 'b?k=new' }, replaced: true });
    t.S.failed = true;
    await t.finishRun();
    assert.deepEqual(t.rows, [[after, 'a'], ['private', 'b?k=new']]);
    assert.equal(jobs[0].result, t.S.items[0]);
  }
});

test('returning to the tab can confirm new access while the next upload is still running', async () => {
  for (const when of ['after', 'waiting to appear', 'before']) {
    const jobs = [{ spec: {} }, { state: 'err', spec: {} }];
    const t = delayedList(jobs);
    t.S.reply = [{ slug: 'a', visibility: 'password' }];
    t.S.holdArrivals = when === 'waiting to appear';
    const earlier = when === 'before' && t.lookAgain(true);
    t.arrived(jobs[0], { data: { slug: 'a', visibility: 'private', url: 'a?k=key' } });
    await (earlier || t.lookAgain(true));
    t.S.failed = true;
    t.release();
    await t.finishRun();
    assert.deepEqual(t.rows[0], earlier ? ['private', 'a?k=key'] : ['password', 'a'], when);
  }
});

test('a delayed upload reply and a background list keep the newer access in either order', async () => {
  for (const replyFirst of [true, false]) {
    const jobs = [{ spec: { type: 'zip' } }, { state: 'err', spec: {} }];
    const t = delayedList(jobs);
    const reply = () => t.arrived(jobs[0], { data: { slug: 'a', visibility: 'private', url: 'a?k=key', updatedAt: '2026-01-02T12:00:00Z' } });
    if (replyFirst) reply();
    t.S.reply = [{ slug: 'a', visibility: 'password', updatedAt: '2026-01-03T12:00:00Z' }];
    await t.lookAgain(true);
    if (!replyFirst) reply();
    t.S.failed = true;
    t.release();
    await t.finishRun();
    assert.deepEqual(t.rows[0], ['password', 'a']);
  }
});

test('a local access change can be newer than a cached response or a completed replacement', async () => {
  for (const newer of [true, false]) {
    const jobs = [{ spec: {} }, { state: 'err', spec: {} }];
    const t = delayedList(jobs);
    t.arrived(jobs[0], { replaced: true, data: { slug: 'a', visibility: 'private', url: 'a?k=key', updatedAt: '2026-01-02T12:00:00Z' } });
    const row = { slug: 'a', visibility: 'password', updatedAt: newer ? '2026-01-03T12:00:00Z' : '2026-01-01T12:00:00Z' };
    if (newer) t.S.items = [row];
    else { t.S.reply = [row]; await t.lookAgain(true); }
    t.S.failed = true;
    t.release();
    await t.finishRun();
    assert.deepEqual(t.rows[0], newer ? ['password', 'a'] : ['private', 'a?k=key']);
  }
});

test('canceling a second upload uses current access for the first file’s notification', async () => {
  for (const failed of [false, true]) {
    const jobs = [{ spec: { type: 'md' } }, { state: 'err', signedOut: true, spec: {} }];
    const t = delayedList(jobs);
    const data = { slug: 'a', visibility: 'private', url: 'a?k=key', updatedAt: '2026-01-02T12:00:00Z' };
    t.arrived(jobs[0], { data });
    t.S.reply = [data];
    t.release();
    await t.finishRun();
    assert.equal(jobs[0].filled, true);
    jobs.pop();
    t.S.closed = true;
    t.S.failed = failed;
    t.S.reply = [{ slug: 'a', visibility: 'password', updatedAt: '2026-01-03T12:00:00Z' }];
    await t.finishRun();
    assert.equal(t.S.toastLink, failed ? 'a?k=key' : 'a');
  }
});

test('reusing an address does not inherit the title, type or expiry of a waiting file', async () => {
  const jobs = [{ spec: { type: 'md', fields: { title: 'New report' } } }, { state: 'err', spec: {} }];
  const t = delayedList(jobs);
  t.S.holdArrivals = true;
  t.S.reply = [{ slug: 'a', type: 'zip', title: 'Old site', visibility: 'private', expiresAt: '2026-04-01T00:00:00Z', updatedAt: '2026-01-01T12:00:00Z' }];
  await t.lookAgain(true);
  t.arrived(jobs[0], { data: { slug: 'a', visibility: 'private', url: 'a?k=key', updatedAt: '2026-01-02T12:00:00Z' } });
  t.S.failed = true;
  t.release();
  await t.finishRun();
  assert.deepEqual(jobs[0].result, { slug: 'a', type: 'md', title: 'New report', visibility: 'private' });
});

test('a replacement keeps the original title and link expiry only for the file it replaced', async () => {
  for (const same of [true, false]) {
    const createdAt = '2025-01-01T12:00:00Z', expiresAt = '2026-04-01T00:00:00Z';
    const spec = { type: 'md', fields: { title: 'Provisional' }, sent: { replacing: { createdAt } } };
    const jobs = [{ spec }, { state: 'err', spec: {} }];
    const t = delayedList(jobs);
    t.S.items = [{ slug: 'a', type: 'md', title: 'Original', visibility: 'private', createdAt: same ? createdAt : '2025-02-01T12:00:00Z', expiresAt, updatedAt: '2026-01-01T12:00:00Z' }];
    t.arrived(jobs[0], { replaced: true, data: { slug: 'a', visibility: 'private', url: 'a?k=key', updatedAt: '2026-01-02T12:00:00Z' } });
    t.S.failed = true;
    t.release();
    await t.finishRun();
    assert.equal(jobs[0].result.title, same ? 'Original' : 'Provisional');
    assert.equal(jobs[0].result.expiresAt, same ? expiresAt : undefined);
  }
});

// The ZIP upload and its settings are separate requests. A list read between them
// knows the new content, but it cannot know yet whether the settings will stick.
async function replaceZip(visibility, fields, savedAs) {
  const code = /async function replaceInstead\([^]*?\n\}\n/.exec(publish)[0];
  const createdAt = '2025-01-01T12:00:00Z', updatedAt = '2026-01-02T12:00:00Z';
  const site = { slug: 'a', type: 'zip', visibility, createdAt, title: 'Original', expiresAt: '2026-02-01T12:00:00Z',
    contentUpdatedAt: 'first', updatedAt: '2026-01-01T12:00:00Z' };
  const spec = { type: 'zip', kind: 'zip', fields, explicit: { title: !!fields.title }, update: { slug: 'a', createdAt, was: 'first' } };
  const jobs = [{ spec, el: { insertAdjacentHTML() {} } }, { state: 'err', spec: {} }];
  const t = delayedList(jobs);
  t.S.items = [site];
  const helpers = {
    bySlug: () => site, canFollow: () => true, loadData: async () => true, untouched: () => true,
    sending(s, slug, sent) { s.sent = sent; return {}; },
    goesRaw: () => true, isBinary: () => false, queryOf: () => new URLSearchParams(), heard: r => r,
    upload: async () => ({ ok: true, data: { slug: 'a', visibility, updatedAt, url: visibility === 'private' ? 'a?k=old' : 'a' } }),
    api: async (method, path, patch) => {
      assert.deepEqual([method, path, patch], ['PATCH', '/api/artifacts/a', fields]);
      if (!savedAs) return { ok: false, status: 429 };
      t.S.items = [{ ...site, visibility: savedAs, updatedAt: savedAs === visibility ? updatedAt : '2026-01-02T13:00:00Z' }];
      return { ok: true, data: { visibility: savedAs, url: savedAs === 'private' ? 'a?k=new' : 'a', updatedAt: '2026-01-03T12:00:00Z' } };
    },
    errText: () => 'Busy',
  };
  const replace = new Function(...Object.keys(helpers), code + '; return replaceInstead;')(...Object.values(helpers));
  const reply = await replace(spec, 'a');
  assert.equal(!!reply.warn, !savedAs);
  t.arrived(jobs[0], reply);
  t.S.failed = true;
  t.release();
  await t.finishRun();
  return { site, result: jobs[0].result, rows: t.rows };
}

test('a ZIP replacement shows only saved settings when the following library read fails', async () => {
  const fields = { title: 'Requested', expiresAt: '2026-04-02T12:00:00Z' };
  for (const visibility of ['private', 'public']) {
    for (const saved of [false, true]) {
      const { site, result: a } = await replaceZip(visibility, fields, saved && visibility);
      assert.deepEqual([a.title, a.expiresAt], saved ? [fields.title, fields.expiresAt] : [site.title, site.expiresAt], visibility);
    }
  }
});

test('saving ZIP tags also confirms a concurrent access change and its share link', async () => {
  const fields = { tags: ['report'] };
  const locked = await replaceZip('private', fields, 'password');
  assert.deepEqual(locked.rows, [['password', 'a']]);
  const shared = await replaceZip('password', fields, 'private');
  assert.deepEqual(shared.rows, [['private', 'a?k=new']]);
  const open = await replaceZip('private', fields, 'public');
  assert.deepEqual(open.rows, [['public', 'a']]);
});

test('an older full read cannot undo the password warning from a newer tab refresh', async () => {
  const jobs = [{ spec: {} }, { state: 'err', spec: {} }];
  const t = delayedList(jobs);
  const uploaded = { slug: 'a', visibility: 'private', updatedAt: '2026-01-02T12:00:00Z', url: 'a?k=old' };
  t.arrived(jobs[0], { data: uploaded });
  t.S.reply = [uploaded];
  const first = t.finishRun();
  await t.started;
  t.S.reply = [{ slug: 'a', visibility: 'password', updatedAt: '2026-01-03T12:00:00Z' }];
  await t.lookAgain(true);
  t.release();
  await first;
  assert.deepEqual(t.rows, [['password', 'a']]);
  assert.equal(t.S.items[0].visibility, 'password');
  assert.notEqual(t.tag(), '1');
});

test('a successful independent refresh clears the need to read after a later failed batch', async () => {
  const t = delayedList(['a', 'b'].map((slug) => ({ state: 'done', slug, spec: {}, visibility: 'public' })));
  t.S.failed = true;
  t.release();
  await t.finishRun();
  t.S.failed = false;
  t.S.reply = [{ slug: 'a' }, { slug: 'b' }];
  await t.loadData();
  t.RUN.jobs = [{ state: 'err' }, { state: 'err' }];
  await t.finishRun();
  assert.equal(t.reads(), 2);
});

test('concurrent absent replacement checks both offer retry, a lost read stays unconfirmed', async () => {
  const jobs = ['a', 'b', 'c'].map((slug) => ({
    state: 'err', unsure: true, el: { contains: () => true }, spec: { sent: { slug, id: slug, replacing: { was: 1 } } },
  }));
  const t = delayedList(jobs);
  t.S.reply = jobs.map((j) => ({ slug: j.spec.sent.slug, contentUpdatedAt: 1 }));
  const earlier = t.checkUpload(jobs[0], {});
  await t.started;
  await t.checkUpload(jobs[1], {});
  t.release();
  await earlier;
  t.S.failed = true;
  await t.checkUpload(jobs[2], {});
  assert.ok(jobs[0].absent && jobs[1].absent);
  assert.ok(jobs[2].unsure && !jobs[2].absent);
});

test('a result waits for sign-in if the session ends during its refresh', async () => {
  const t = delayedList([{ state: 'done', slug: 'a' }]);
  t.S.reply = [{ slug: 'a' }];
  const earlier = t.finishRun();
  t.body.dataset.state = 'lock';
  t.release();
  await earlier;
  assert.deepEqual(t.S.items, []);
  assert.deepEqual(t.titles, []);
  assert.ok(t.RUN.refreshPending);
});

test('an earlier user cannot supply the next library or its cache', async () => {
  const t = delayedList([]);
  t.S.reply = [{ slug: 'a' }];
  const earlier = t.loadData();
  t.S.user = 'two';
  t.release();
  assert.equal(await earlier, false);
  assert.deepEqual(t.S.items, []);
  assert.equal(t.tag(), undefined);
});

test('a palette upload cannot copy links over a newer batch while the list refreshes', async () => {
  const palette = await readFile(new URL('../public/dashboard/palette.js', import.meta.url), 'utf8');
  const send = /async function send\(specs\) \{[^]*?\n\}\n/.exec(palette)[0];
  const first = ['a', 'b'].map((slug) => ({ state: 'done', slug, url: slug, result: { slug } }));
  const next = [{ state: 'done', slug: 'c' }];
  const RUN = { jobs: first };
  const writes = [];
  const helpers = {
    RUN, $: () => ({ open: false }), guard: () => () => false, publishBlock() {},
    bySlug: (slug) => ({ slug }), shareUrlFor: (_, url) => url,
    copyText: (links) => links.then((text) => writes.push(text), () => false),
  };
  const publish = new Function(...Object.keys(helpers), 'runPublishes', `${send}; return send;`);
  const sendBatch = publish(...Object.values(helpers), async () => {});
  const pending = sendBatch(first);
  RUN.jobs = next;
  writes.push('c');
  await pending;
  await Promise.resolve();
  assert.deepEqual(writes, ['c']);

  // A failed single upload clears the list so the form can show the error.
  const failed = publish(...Object.values(helpers), async () => {
    await Promise.resolve();
    RUN.jobs = [];
    return { cancelled: true };
  });
  assert.equal(await failed(next), 'Not published.');
});

for (const first of ['retry', 'original']) {
  test('a palette retry ignores stale results when the ' + first + ' refresh finishes first', async () => {
    const start = await readFile(new URL('../public/dashboard/start.js', import.meta.url), 'utf8');
    const palette = await readFile(new URL('../public/dashboard/palette.js', import.meta.url), 'utf8');
    const retry = /function retryJob\([^]*?\n\}\n/.exec(start)[0];
    const finish = /async function finishRun\([^]*?\n\}\n/.exec(start)[0];
    const send = /async function send\(specs\) \{[^]*?\n\}\n/.exec(palette)[0];
    const jobs = ['a', 'b', 'c'].map((slug) => ({ slug, url: slug, spec: {}, el: {}, state: 'done' }));
    jobs[2].state = 'err';
    const original = Promise.withResolvers(), retried = Promise.withResolvers();
    const refreshes = [original, retried], writes = [], rows = [], titles = [];
    let second;
    const helpers = {
      RUN: { jobs, revision: 0, landing: [] }, document: { body: { dataset: { state: 'app' } } },
      S: { rank: new Map(), rankSeq: 0 }, listRequest: 0, appliedRequest: 0, FRESH: { waiting: new Map() }, ts: Date.parse,
      loadData: () => refreshes.shift().promise, renderAll() {},
      $: () => ({ open: true, focus() {} }), guard: () => () => false, publishBlock() {},
      bySlug: (slug) => ({ slug }), shareUrlFor: (_, url) => url,
      copyText: (links) => links.then((text) => writes.push(text), () => false),
      runPublishes: () => finishRun(),
      drainRun() { jobs[2].state = 'done'; second = finishRun(); },
      runTitle: (title) => titles.push(title), slipHtmlFor() {}, setFoot() {}, hideButton: '',
      fillRow: (_, file) => rows.push(file.slug), loadsLine() {},
      saySeveral() {}, ic() {}, copyAllWords() {}, markSeen() {}, AUTO_PREVIEW_TYPES: new Set(), qs() {},
    };
    const { sendBatch, retryJob, finishRun } = new Function(...Object.keys(helpers),
      [retry, finish, send, 'return { sendBatch: send, retryJob, finishRun };'].join('\n'))(...Object.values(helpers));
    const pending = sendBatch(jobs);
    retryJob(jobs[2]);
    titles.length = 0;
    if (first === 'original') {
      original.resolve();
      await pending;
      assert.deepEqual(rows, []);
    }
    retried.resolve();
    await second;
    assert.deepEqual(rows, ['a', 'b', 'c']);
    writes.push('c');
    if (first === 'retry') {
      original.resolve();
      await pending;
    }
    assert.equal(titles.length, 1);
    assert.deepEqual(writes, ['c']);
  });
}

test('only changed batch links refresh the summary, once for simultaneous changes', async () => {
  const script = await readFile(new URL('../public/dashboard/start.js', import.meta.url), 'utf8');
  const code = script.slice(script.indexOf('function fillRow('), script.indexOf('function saySeveral()'));
  let draws = 0;
  const blank = () => '';
  const helpers = {
    qs: () => null, shareUrlFor: (_, url) => url, lasting: async (file, url) => file.updated || url,
    esc: blank, titleOf: blank, fileName: blank, liveWords: blank, needsKey: () => true,
    canAsk: () => false, openWithKey: blank, saySeveral: () => draws++,
  };
  const fill = new Function(...Object.keys(helpers), `${code}; return fillRow;`)(...Object.values(helpers));
  const add = (updated, isConnected = true) => {
    const row = { dataset: {}, isConnected };
    fill(row, { updated }, 'original', false);
    return row;
  };
  const unchanged = [add(), add(), add('new', false)];
  await new Promise(setImmediate);
  assert.equal(draws, 0);
  assert.equal(unchanged[0].dataset.url, 'original');
  const changed = [add('first'), add('second')];
  await new Promise(setImmediate);
  assert.equal(draws, 1);
  assert.deepEqual(changed.map((row) => row.dataset.url), ['first', 'second']);
});
