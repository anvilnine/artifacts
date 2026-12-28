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

test('a delayed batch refresh cannot replace newer links or clear the selection after a retry', async () => {
  const library = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const load = library.slice(library.indexOf('let lastList = null;'), library.indexOf('// Where the person was'));
  const script = await readFile(new URL('../public/dashboard/start.js', import.meta.url), 'utf8');
  const finish = /async function finishRun\([^]*?\n\}\n/.exec(script)[0];
  for (const action of ['new batch', 'retry']) {
    const first = [{ state: 'done', slug: 'a', url: 'a', spec: { fields: {} } }];
    const RUN = { jobs: first, revision: 0 }, held = Promise.withResolvers();
    const S = { loaded: true, pendingDeletes: new Set(), rank: new Map(), rankSeq: 0, sel: new Set() };
    const bySlug = (slug) => S.items.find((a) => a.slug === slug);
    let old = true;
    const helpers = {
      RUN, S, bySlug, document: { body: { dataset: { state: 'app' } } },
      FRESH: { waiting: new Map() }, deriveProjects() {}, offline() {}, renderAll() {},
      takeRegistry(rows) { S.registry = rows; },
      async api(_, path) {
        if (path === '/api/trash') return old ? held.promise : { ok: true, data: [] };
        if (path === '/api/projects') return { ok: true, data: old ? [] : [{ path: 'Team' }] };
        const data = old ? [{ slug: 'a', visibility: 'public' }] : [{ slug: 'a', visibility: 'private' }, { slug: 'c' }];
        return { ok: true, status: 200, tag: old ? 'previous' : 'current', data, text: JSON.stringify(data) };
      },
      fillTicket: () => assert.fail('the older batch tried to draw a result in the newer dialog'),
    };
    const { finishRun, loadData, tag } = new Function(...Object.keys(helpers),
      `${load}\n${finish}\nreturn { finishRun, loadData, tag: () => lastList.tag };`)(...Object.values(helpers));
    const refresh = finishRun();
    if (action === 'retry') RUN.revision++;
    else RUN.jobs = [{ state: 'done', slug: 'c' }];
    old = false;
    await loadData();
    S.sel.add('c');
    held.resolve({ ok: true, data: [{ slug: 'old' }] });
    await refresh;
    assert.equal(bySlug('a').visibility, 'private', action);
    assert.ok(bySlug('c') && S.sel.has('c'), action);
    assert.equal(S.registry[0].path, 'Team');
    assert.equal(S.trashCount, 0);
    assert.equal(tag(), 'current');
    assert.ok(!first[0].filled);
  }
});

test('a failed batch still refreshes files published by the preceding batch', async () => {
  const script = await readFile(new URL('../public/dashboard/start.js', import.meta.url), 'utf8');
  const finish = /async function finishRun\([^]*?\n\}\n/.exec(script)[0];
  const RUN = { jobs: [{ state: 'done', slug: 'a' }], revision: 0 };
  const held = Promise.withResolvers(), shown = [], titles = [];
  let reads = 0, items = [];
  const helpers = {
    RUN, document: { body: { dataset: { state: 'app' } } },
    async loadData(_, current) {
      if (++reads === 1) await held.promise;
      if (current && !current()) return false;
      items = ['a'];
      return true;
    },
    renderAll() { shown.push(...items); },
    runTitle: (t) => titles.push(t), setFoot() {}, saySeveral() {}, qs() {},
    $: () => ({ open: true }),
  };
  const finishRun = new Function(...Object.keys(helpers), finish + ';return finishRun;')(...Object.values(helpers));
  const previous = finishRun();
  RUN.jobs = [{ state: 'err' }, { state: 'err' }];
  await finishRun();
  held.resolve();
  await previous;
  assert.deepEqual(shown, ['a']);
  assert.deepEqual(titles, ['Nothing was published']);
  await finishRun();
  assert.equal(reads, 2, 'a failure alone needs no extra read');
});

for (const replacing of [true, false]) {
  test(replacing ? 'an old replacement check cannot change a newer batch' : 'checking one upload cannot clear a selection after another retries', async () => {
    const script = await readFile(new URL('../public/dashboard/start.js', import.meta.url), 'utf8');
    const check = /async function checkUpload\([^]*?\n\}\n/.exec(script)[0];
    const look = /async function lookForUpload\([^]*?\n\}\n/.exec(publish)[0];
    const job = { state: 'err', spec: { sent: { id: 'test', slug: 'a', replacing } }, el: { contains: () => true } };
    const RUN = { jobs: [job], revision: 0 };
    const started = Promise.withResolvers(), delayed = Promise.withResolvers();
    const selected = new Set();
    const helpers = {
      RUN, busy: () => () => {}, UNSURE: new Map(),
      api: async () => ({ ok: true, data: { state: 'absent' } }),
      async loadData(_, current) {
        started.resolve();
        await delayed.promise;
        if (current && !current()) return false;
        selected.clear();
        return true;
      },
      keep() {}, showFailure() {}, bySlug: () => ({}), untouched: () => true, finishRun() {}, qs() {},
    };
    const checkUpload = new Function(...Object.keys(helpers), [look, check, 'return checkUpload;'].join('\n'))(...Object.values(helpers));
    const pending = checkUpload(job, {});
    await started.promise;
    if (replacing) RUN.jobs = [];
    else RUN.revision++;
    selected.add('c');
    delayed.resolve();
    await pending;
    assert.ok(selected.has('c'));
  });
}

test('a palette upload cannot copy links over a newer batch while the list refreshes', async () => {
  const palette = await readFile(new URL('../public/dashboard/palette.js', import.meta.url), 'utf8');
  const send = /async function send\(specs\) \{[^]*?\n\}\n/.exec(palette)[0];
  const first = ['a', 'b'].map((slug) => ({ state: 'done', slug, url: slug }));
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
      S: { rank: new Map(), rankSeq: 0 }, loadData: () => refreshes.shift().promise, renderAll() {},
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
