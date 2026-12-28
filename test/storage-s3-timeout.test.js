// The deadline the s3 backend puts on a streamed read. It covers the wait for the response
// headers and nothing after them, so a stalled endpoint fails the request while a slow download
// runs to the end. Driven against a local HTTP server: no bucket is involved, because the helper
// takes the fetch as a function.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createUsage } from '../lib/usage-report.js';
import { createLibraryReader } from '../storage/library.js';
import { createLimits } from '../lib/limits.js';
import { createHtmlCache } from '../lib/html-cache.js';
import { contentRevision } from '../lib/revision.js';

// aws4fetch is an optional dependency, and storage/s3.js imports it at the top.
const s3 = await import('../storage/s3.js').catch(() => null);
const skip = s3 ? false : 'aws4fetch is not installed';

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test('a read whose headers never arrive is failed at the deadline', { skip }, async () => {
  const upstream = await serve(() => {}); // accepts the request and never answers
  try {
    const started = Date.now();
    await assert.rejects(
      () => s3.headersWithin(50, (signal) => fetch(upstream.url, { signal })),
      { name: 'TimeoutError' },
    );
    assert.ok(Date.now() - started < 2000);
  } finally {
    await upstream.close();
  }
});

test('a body that outlasts the deadline still streams to the end', { skip }, async () => {
  const upstream = await serve((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.write('first ');
    setTimeout(() => res.end('second'), 700);
  });
  try {
    // Long enough for the headers on a busy machine, shorter than the body.
    const res = await s3.headersWithin(500, (signal) => fetch(upstream.url, { signal }));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'first second');
  } finally {
    await upstream.close();
  }
});


// Use the real signer and intercept only the request leaving it.
async function bucket(t, fetch, hosted = false) {
  const env = { S3_ENDPOINT: 'https://store.invalid', S3_BUCKET: 'files', S3_ACCESS_KEY_ID: 'key',
    S3_SECRET_ACCESS_KEY: 'secret', S3_PREFIX: '', HOSTED: hosted ? '1' : '' };
  const saved = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key in env) {
      if (key in saved) process.env[key] = saved[key];
      else delete process.env[key];
    }
  });
  t.mock.method(globalThis, 'fetch', fetch);
  return s3.create();
}

test('an HTML read without a usable S3 marker uses one GET and keeps no revision', { skip }, async t => {
  const headers = [
    { etag: 'W/"report"', 'content-length': '2' },
    { 'content-length': '2' },
    { etag: '"report"' },
  ];
  const calls = [];
  const store = await bucket(t, async req => {
    calls.push(req.method);
    return new Response('ab', { headers: headers[calls.length - 1] });
  });
  const lookup = createHtmlCache(store);
  for (let i = 0; i < headers.length; i++) {
    const page = await lookup('report');
    assert.equal((await page.read()).toString(), 'ab');
    assert.equal(page.revision, contentRevision('html', 'ab'));
    assert.equal(page.size, 2);
    assert.equal((await lookup('report')).revision, undefined);
    assert.equal(calls.length, i + 1);
    assert.equal(calls[i], 'GET');
  }
});

async function stalledHtml(t, etag) {
  const headers = { etag, 'content-length': '2' };
  let reads = 0;
  const closed = Promise.withResolvers();
  const upstream = await serve((req, res) => {
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    if (++reads === 1) {
      res.once('close', closed.resolve);
      res.write('a');
    } else res.end('ab');
  });
  t.after(() => upstream.close());
  const request = globalThis.fetch;
  const deadline = new AbortController();
  const store = await bucket(t, async req => {
    const response = await request(upstream.url, { method: req.method, signal: req.signal });
    // Expire the injected deadline only after the first byte has arrived.
    if (reads === 1) setImmediate(() => deadline.abort(new DOMException('Timed out', 'TimeoutError')));
    return response;
  });
  const page = await createHtmlCache(store)('report');
  const clock = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const first = page.read();
  const second = page.read();
  await Promise.all([first, second].map(read => assert.rejects(read, { name: /^(Timeout|Abort)Error$/ })));
  await closed.promise;
  assert.equal(reads, 1);
  clock.mock.restore();
  assert.equal((await page.read()).toString(), 'ab');
  assert.equal(reads, 2);
}

test('a stalled HTML body releases all readers and the next request can retry',
  { skip, timeout: 2000 }, t => stalledHtml(t, '"report"'));

test('a stalled HTML body with a weak ETag fails at the first deadline',
  { skip, timeout: 2000 }, t => stalledHtml(t, 'W/"report"'));

const page = body => new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${body}</ListBucketResult>`);
const entry = (key, size, tag = '') =>
  `<Contents><Key>${key}</Key><Size>${size}</Size>${tag && `<ETag>"${tag}"</ETag>`}</Contents>`;

test('small S3 lists read in one round and large lists keep reads bounded', { skip }, async t => {
  const slugs = Array.from({ length: 40 }, (_, i) => 'row-' + i);
  let pending = 0, peak = 0;
  const store = await bucket(t, async () => page(slugs.map(s => `<CommonPrefixes><Prefix>${s}/</Prefix></CommonPrefixes>`).join('')));
  store.readRecord = async () => {
    peak = Math.max(peak, ++pending);
    await Promise.resolve();
    pending--;
    return { buffer: Buffer.from('{}') };
  };
  assert.equal((await store.listMetas()).length, slugs.length);
  assert.equal(peak, slugs.length);

  slugs.push(...Array.from({ length: 1000 }, (_, i) => 'more-' + i));
  for (const width of [undefined, Infinity]) {
    peak = 0;
    const rows = await store.listMetas({ width });
    assert.ok(peak > 1 && peak < slugs.length);
    assert.deepEqual(rows.map(row => row.slug), slugs);
  }
});

test('a write with a lost reply can land after the next hosted count', { skip }, async t => {
  let title = 'old';
  const body = () => JSON.stringify({ slug: 'one', title });
  const store = await bucket(t, async req => {
    if (req.method === 'PUT') throw new Error('lost reply');
    if (req.url.includes('list-type')) return page(entry('one/meta.json', body().length));
    return new Response(body());
  }, true);
  let previous = new Map();
  const read = async () => {
    const [row] = await store.listMetas({ strict: true, previous });
    previous.set('one', row);
    return JSON.parse(row.buffer).title;
  };
  assert.equal(await read(), 'old');
  await assert.rejects(store.put('one/meta.json', body().replace('old', 'new')), /lost reply/);
  assert.equal(await read(), 'old');
  title = 'new';
  assert.equal(await read(), 'new');
});

test('a record edited between LIST and GET cannot stop unrelated uploads', { skip }, async t => {
  const { createLimits } = await import('../lib/limits.js');
  let changes = 0, stableReads = 0;
  const stable = JSON.stringify({ slug: 'stable', type: 'md' });
  const body = () => JSON.stringify({ slug: 'one', type: 'md', title: 'x'.repeat(changes) });
  const store = await bucket(t, async req => {
    if (req.url.includes('list-type')) return page(entry('one/meta.json', body().length) + entry('one/source.md', 123)
      + entry('stable/meta.json', stable.length, 'fixed') + entry('stable/source.md', 50));
    if (req.url.endsWith('/stable/meta.json')) {
      stableReads++;
      return new Response(stable, { headers: { ETag: '"fixed"' } });
    }
    changes++;
    return new Response(body());
  });
  const limits = createLimits({ storage: store, env: { MAX_LIVE_FILES: '3' },
    listMetas: rows => rows.map(row => JSON.parse(row.buffer)) });
  await limits.write({ isNew: true }, async () => {});
  assert.ok(changes > 1 && changes < 5);
  assert.equal(stableReads, 1);
  assert.equal((await limits.usage()).files, 2);
});

// Change the source as its record is read, as a replacement that stops before writing meta.json can.
async function reportBucket(t) {
  const state = { size: 8192, onRead: null, tag: 'a', weak: false, assets: 0, heads: 0, folders: 0, changed: 'file-0', gone: false, hold: null, held: 0 };
  // Answers to LIST and HEAD wait for state.hold, after reading the state as it was when they came.
  const respond = async answer => {
    if (!state.hold) return answer;
    state.held++;
    state.onHold?.();
    await state.hold;
    return answer;
  };
  const all = Array.from({ length: 10 }, (_, i) => 'file-' + i);
  const present = () => all.filter(slug => !(state.gone && slug === state.changed));
  const record = slug => JSON.stringify({ slug, type: 'md', updatedAt: 'a' });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const storage = await bucket(t, async req => {
    const url = new URL(req.url);
    if (url.pathname.endsWith('/usage.json')) return new Response(null, { status: 404 });
    if (url.searchParams.has('delimiter')) {
      state.folders++;
      return page(present().map(s => `<CommonPrefixes><Prefix>${s}/</Prefix></CommonPrefixes>`).join(''));
    }
    if (url.searchParams.has('list-type')) {
      const objects = present().map(slug => {
        const size = slug === state.changed ? state.size : 1;
        const meta = entry(slug + '/meta.json', record(slug).length, slug === state.changed ? state.tag : 'a');
        return (state.weak && slug === state.changed ? meta.replace('<ETag>', '<ETag>W/') : meta)
          + (size === null ? '' : entry(slug + '/source.md', size));
      });
      return respond(page(objects.join('') + Array.from({ length: state.assets }, (_, i) => entry('old/site/' + i, 2)).join('')));
    }
    const slug = url.pathname.split('/').at(-2);
    if (!present().includes(slug)) return respond(new Response(null, { status: 404 }));
    if (req.method === 'HEAD') {
      state.heads++;
      const size = slug === state.changed ? state.size : 1;
      return respond(size === null ? new Response(null, { status: 404 }) : new Response(null, { headers: { 'content-length': String(size) } }));
    }
    now++;
    if (slug === state.changed) state.onRead?.();
    return new Response(record(slug), { headers: { ETag: '"a"' } });
  });
  const usage = createUsage({
    storage, version: '1.0.0', backend: 's3',
    recordsWithSizes: createLibraryReader(storage).recordsWithSizes,
    listMetas: rows => rows.map(row => JSON.parse(row.buffer)),
  });
  const count = async () => {
    const { report } = await usage.status();
    return [report.bytes, report.unmeasured];
  };
  const waitFor = held => new Promise(resolve => {
    state.onHold = () => state.held >= held && resolve();
    state.onHold();
  });
  return { state, count, waitFor };
}

test('a usage report sees a changed or missing source under the same record', { skip }, async t => {
  // A replacement during the record GET, a zero-byte source and a missing one, each on a first report.
  for (const [size, after, expected] of [[8192, 150000, [150009, 0]], [0, undefined, [9, 0]], [null, undefined, [9, 1]]]) {
    const { state, count } = await reportBucket(t);
    state.size = size;
    if (after !== undefined) state.onRead = () => { state.size = after; };
    assert.deepEqual(await count(), expected);
  }
});

test('a source deleted during the record GET is unmeasured on the first report', { skip }, async t => {
  const { state, count } = await reportBucket(t);
  state.onRead = () => { state.size = null; };
  assert.deepEqual(await count(), [9, 1]);
});

const gate = () => { let open; return Object.assign(new Promise(resolve => { open = resolve; }), { open: () => open() }); };

test('a report keeps the sizes it read when an older overlapping report saves its own', { skip }, async t => {
  for (const after of [150000, null]) for (const olderLast of [false, true]) await t.test(`${after} ${olderLast}`, async t => {
    const { state, count, waitFor } = await reportBucket(t);
    // The last key, so the first HEADs of each report read it while both reports are open.
    state.changed = 'file-9';
    const first = state.hold = gate();
    const older = count();
    await waitFor(9);
    state.size = after;
    const second = state.hold = gate();
    const newer = count();
    await waitFor(18);
    state.hold = null;
    const expected = after === null ? [9, 1] : [150009, 0];
    for (const [gate, report, sizes] of olderLast ? [[second, newer, expected], [first, older, [8201, 0]]] : [[first, older, [8201, 0]], [second, newer, expected]]) {
      gate.open();
      assert.deepEqual(await report, sizes);
    }
    // An older report that finished last must not leave its size for the next one.
    assert.deepEqual(await count(), expected);
  });
});

test('older reports that finish after the newest one leave its sizes alone', { skip }, async t => {
  const { state, count, waitFor } = await reportBucket(t);
  state.changed = 'file-9';
  const gates = [];
  const reports = [];
  // The middle report sees the file gone, the newest sees it back with a new source.
  for (const [i, change] of [() => {}, () => { state.gone = true; }, () => { state.gone = false; state.size = 150000; }].entries()) {
    change();
    gates.push(state.hold = gate());
    reports.push(count());
    await waitFor(9 * (i + 1));
  }
  state.hold = null;
  const expected = [[8201, 0], [9, 0], [150009, 0]];
  for (const i of [2, 1, 0]) {
    gates[i].open();
    assert.deepEqual(await reports[i], expected[i]);
  }
  assert.deepEqual(await count(), [150009, 0]);
});

test("a report's walk and the record reads from the end together return every record once", { skip }, async t => {
  // "abc-d/" lists before "abc/": the two halves must split on folders as the listing orders them.
  const slugs = new Set(['abc', 'abc-d', 'abd', ...Array.from({ length: 20 }, (_, i) => `row-${String(i).padStart(2, '0')}`)]);
  const keys = () => [...slugs].flatMap(slug => [`${slug}/meta.json`, `${slug}/source.md`]).sort();
  const record = slug => JSON.stringify({ slug });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  // In the warm walk the folder list waits until the walk asks for its second page, and that page
  // waits for the first record read. Wide reads have then taken every folder from "abc-d/" up.
  let warm = false, asked, read;
  const second = new Promise(resolve => { asked = resolve; });
  const enough = new Promise(resolve => { read = resolve; });
  const store = await bucket(t, async req => {
    const url = new URL(req.url);
    if (warm && url.searchParams.has('delimiter')) await second;
    if (warm && url.searchParams.has('continuation-token')) {
      asked();
      await enough;
    }
    if (url.searchParams.has('delimiter')) return page([...slugs].sort((a, b) => (`${a}/` < `${b}/` ? -1 : 1)).map(s => `<CommonPrefixes><Prefix>${s}/</Prefix></CommonPrefixes>`).join(''));
    if (url.searchParams.has('list-type')) {
      const after = url.searchParams.get('continuation-token') ?? '';
      const rest = keys().filter(key => key > after);
      const shown = rest.slice(0, 3);
      const body = shown.map(key => entry(key, key.endsWith('meta.json') ? record(key.split('/')[0]).length : 5, 't-' + key.split('/')[0])).join('');
      return new Response(`<ListBucketResult><IsTruncated>${rest.length > 3}</IsTruncated>${rest.length > 3 ? `<NextContinuationToken>${shown.at(-1)}</NextContinuationToken>` : ''}${body}</ListBucketResult>`);
    }
    const slug = url.pathname.split('/').at(-2);
    now++;
    if (warm) read();
    if (!slugs.has(slug)) return new Response(null, { status: 404 });
    return new Response(record(slug), { headers: { ETag: `"t-${slug}"` } });
  });
  const first = await store.listMetas();
  for await (const listed of store.listSourceSizes(new Set(['abc/source.md']))) assert.ok(listed);
  const previous = new Map(first.map(row => [row.slug, row]));
  slugs.add('abc-a');
  slugs.delete('row-05');
  warm = true;
  const rows = await store.listMetas({ previous, withSizes: true, width: 64 });
  assert.deepEqual(rows.map(row => JSON.parse(row.buffer).slug).sort(), [...slugs].sort());
});

for (const reason of ['weak ETag', 'many site assets']) {
  test(`a report reuses listed sizes after falling back because of ${reason}`, { skip }, async t => {
    const { state, count } = await reportBucket(t);
    assert.deepEqual(await count(), [8201, 0]);
    if (reason === 'weak ETag') state.weak = true;
    else state.assets = 1001;
    await count();
    state.folders = state.heads = 0;
    assert.deepEqual(await count(), [8201, 0]);
    assert.equal(state.folders, 1);
    assert.equal(state.heads, 0);
  });
}

test('a bucket full of old site assets needs no HEADs and a plain list can skip them', { skip }, async t => {
  const { createLimits } = await import('../lib/limits.js');
  const record = JSON.stringify({ slug: 'old', type: 'zip' });
  let flat = 0, heads = 0;
  const store = await bucket(t, async req => {
    const query = new URL(req.url).searchParams;
    if (query.has('delimiter')) return page('<CommonPrefixes><Prefix>old/</Prefix></CommonPrefixes>');
    if (query.has('list-type')) {
      flat++;
      return page(entry('old/meta.json', record.length) +
        Array.from({ length: 1001 }, (_, i) => entry('old/site/' + i, 2)).join(''));
    }
    if (req.method === 'HEAD') heads++;
    return new Response(record);
  }, true);
  const limits = createLimits({ storage: store, env: { STORAGE_LIMIT_MB: '10' },
    listMetas: rows => rows.map(row => JSON.parse(row.buffer)) });
  const room = await limits.usage();
  assert.equal(room.bytes, 1002 * 4096 + 2002 + record.length);
  await limits.usage();
  assert.equal((await limits.records()).length, 1);
  assert.equal(heads, 0);
  assert.equal(flat, 2);
});

test('a record the store cannot give is named, and a cut list of files fails', { skip }, async t => {
  let cut = false;
  const store = await bucket(t, async req => {
    if (!req.url.includes('list-type')) return new Response('{}', { status: req.url.includes('/two/') ? 403 : 200 });
    const list = await page(['one', 'two'].map(s => `<CommonPrefixes><Prefix>${s}/</Prefix></CommonPrefixes>`).join('')).text();
    return new Response(cut ? list.slice(0, 120) : list);
  });
  const unread = [];
  const rows = await store.listMetas({ strict: true, unreadable: slug => unread.push(slug) });
  assert.deepEqual([rows.map(row => row.slug), unread], [['one'], ['two']]);
  cut = true;
  await assert.rejects(store.listMetas({ strict: true, unreadable: () => {} }), /Incomplete/);
});

// A rename between two pages hides the file from both, and a server at its limit would take one too many.
test('a count looks once more when a file is on no page of the listing', { skip }, async t => {
  const body = slug => JSON.stringify({ slug, type: 'md', createdAt: '2026-01-01T00:00:00.000Z' });
  let home = 'old', hidden = false, lists = 0;
  const store = await bucket(t, async req => {
    const url = new URL(req.url);
    if (!url.searchParams.has('list-type')) return new Response(body(url.pathname.split('/').at(-2)));
    const second = url.searchParams.has('continuation-token');
    if (!second) lists++;
    const file = slug => entry(`${slug}/meta.json`, body(slug).length, slug) + entry(`${slug}/source.md`, 5);
    if (!second) return new Response(`<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>n</NextContinuationToken>${file('first')}</ListBucketResult>`);
    if (hidden) { hidden = false; return page(''); }
    return page(file(home));
  });
  const limits = createLimits({ env: { MAX_LIVE_FILES: '9' }, storage: store, listMetas: rows => rows.map(row => JSON.parse(row.buffer)) });
  assert.equal((await limits.snapshot()).room.files, 2);
  [home, hidden, lists] = ['new', true, 0];
  assert.equal((await limits.snapshot()).room.files, 2);
  assert.equal(lists, 2);
});

test('a record is reused only under one strong ETag from the listing and the read', { skip }, async t => {
  // The ETag the listing sends, the one a read sends, and whether the store is hosted.
  const cases = [[undefined, '"r"', true], ['W/"r"', 'W/"r"', false], ['"r"', undefined, false], ['"r"', 'W/"r"', false], ['"r"', '"r"', false]];
  for (const [listed, sent, hosted] of cases) await t.test(`${listed} ${sent} ${hosted}`, async t => {
    let title = 'aaaa', gets = 0;
    const record = () => JSON.stringify({ slug: 'one', title });
    const tag = value => value?.replace('r', title);
    const store = await bucket(t, async req => {
      const query = new URL(req.url).searchParams;
      if (query.has('delimiter')) return page('<CommonPrefixes><Prefix>one/</Prefix></CommonPrefixes>');
      const etag = listed ? `<ETag>${tag(listed).replaceAll('"', '&quot;')}</ETag>` : '';
      if (query.has('list-type')) return page(`<Contents><Key>one/meta.json</Key><Size>${record().length}</Size>${etag}</Contents>`);
      gets++;
      return new Response(record(), { headers: sent ? { ETag: tag(sent) } : {} });
    }, hosted);
    const reuse = listed === '"r"' && sent === '"r"';
    // A held clock: a slow machine must not make the walk lose to reading every record.
    t.mock.method(performance, 'now', () => 0);
    const library = createLibraryReader(store);
    const list = async () => {
      gets = 0;
      const [row] = await library.records();
      return { gets, title: JSON.parse(row.buffer).title };
    };
    await list();
    assert.equal((await list()).gets, reuse ? 0 : 1);
    // Another writer changes the record and keeps its size.
    title = 'bbbb';
    assert.deepEqual(await list(), { gets: 1, title: 'bbbb' });
    // A count reuses as well, except a hosted store's own stamps (see noteWrite).
    const first = await store.listMetas({ strict: true, previous: new Map() });
    gets = 0;
    await store.listMetas({ strict: true, previous: new Map(first.map(row => [row.slug, row])) });
    assert.equal(gets, reuse || (hosted && !listed) ? 0 : 1);
  });
});

test('a record read under another ETag than the listing showed is read again', { skip }, async t => {
  // Listed as A, changed to B of the same size before the GET, and back to A by the next listing.
  const [a, b] = [JSON.stringify({ slug: 'one', title: 'a' }), JSON.stringify({ slug: 'one', title: 'b' })];
  let gets = 0;
  const store = await bucket(t, async req => {
    if (req.url.includes('list-type')) return page(entry('one/meta.json', a.length, 'ea'));
    gets++;
    return new Response(gets === 1 ? b : a, { headers: { ETag: gets === 1 ? '"eb"' : '"ea"' } });
  });
  const first = await store.listMetas({ strict: true, previous: new Map() });
  const [row] = await store.listMetas({ strict: true, previous: new Map(first.map(r => [r.slug, r])) });
  assert.equal(JSON.parse(row.buffer).title, 'a');
  assert.equal(gets, 2);
});
