import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('search keeps the first and previous windows and every unfinished title', async () => {
  const source = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const code = /function trimSearchCards\([^]*?\n\}/.exec(source)[0];
  const deskFiles = ['child', 'first', 'edit1', 'old', 'edit2', 'last', 'deep', 'now'].map(slug => ({ slug }));
  const fileElements = new Map(deskFiles.map(({ slug }) => [slug, {
    isConnected: slug === 'now', editing: slug.startsWith('edit'), preview: { slug },
  }]));
  const watched = new Set([...fileElements.values()].map(row => row.preview));
  const wanted = new Set(watched);
  const sized = new Set(watched);
  const stubs = {
    WINDOW: 1, S: { shown: ['last', 'deep'] }, deskFiles, fileElements, direct: a => a.slug !== 'child',
    qs: (_, row) => row.editing, qsa: (_, row) => [row.preview],
    PREVIEWS: { wanted }, pvObserver: { unobserve: el => watched.delete(el) },
    liveSizer: { unobserve: el => sized.delete(el) },
  };
  const trim = new Function(...Object.keys(stubs), `${code}; return trimSearchCards;`)(...Object.values(stubs));

  trim(true);
  assert.deepEqual([...fileElements.keys()], ['first', 'edit1', 'edit2', 'last', 'now']);
  fileElements.get('now').isConnected = false;
  fileElements.get('first').isConnected = true;
  fileElements.get('edit1').editing = false;
  trim(false);
  assert.deepEqual([...fileElements.keys()], ['first', 'edit2']);
  for (const set of [watched, wanted, sized]) assert.deepEqual([...set].map(el => el.slug), ['first', 'edit2']);
});

test('a late preview abort retries only the card still in use and leaves a newer read alone', async () => {
  const source = await readFile(new URL('../public/dashboard/file.js', import.meta.url), 'utf8');
  const code = /function showLive\([^]*?\n\}/.exec(source)[0];
  const read = Promise.withResolvers();
  const liveDocs = new Map();
  const showLive = new Function('liveDocs', 'pageDocument', 'stillDrawn', `${code}; return showLive;`)(
    liveDocs, () => read.promise, box => box.current);
  const retried = [];
  const draw = current => showLive({ dataset: { live: 'report', v: '1' }, current }, null, () => retried.push(current));
  const old = draw(false);
  const current = draw(true);
  const newer = Promise.resolve('<p>Updated</p>');
  liveDocs.set('report 1', newer);
  read.reject(new DOMException('Stopped', 'AbortError'));
  await Promise.all([old, current]);
  assert.deepEqual(retried, [true]);
  assert.equal(liveDocs.get('report 1'), newer);
});
