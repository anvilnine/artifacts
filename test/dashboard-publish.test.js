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
  const drain = new Function('RUN', 'document', 'api', 'sendJob', 'bySlug', 'PUBLISHED_NOW', 'showFailure', 'finishRun', `${code}; return drainRun;`)(
    { jobs }, { body: { dataset: { state: 'app' } } }, api, sendJob, slug => slug === 'live', new Set(), () => {}, () => {});
  await drain(false);
  assert.deepEqual(sent, ['first', 'live', 'second', 'unconfirmed']);
  assert.equal(jobs[1].state, 'err');
  jobs[1].state = 'wait';
  await drain(false);
  assert.deepEqual(sent, ['first', 'live', 'second', 'unconfirmed', 'new']);
});
