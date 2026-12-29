// Card previews on a slow line: they must not stand in front of what the person asked for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
const code = /const PREVIEWS = [^]*?(?=const savedPictures)/.exec(source)[0];

test('two card previews at a time, what left the screen is not read, and an opened file takes over', async () => {
  const read = [], stopped = [];
  let seen;
  class Observer {
    constructor(callback) { seen = callback; }
    unobserve() {}
  }
  const fetchPreview = (img, signal) => new Promise((resolve) => {
    read.push(img.dataset.pv);
    signal?.addEventListener('abort', () => { stopped.push(img.dataset.pv); resolve(); });
  });
  const { holdPreviews } = new Function('window', 'IntersectionObserver', 'showPreview', 'bySlug', 'CARD_PAGE', 'lineBusy', 'setTimeout', `${code}; return { holdPreviews };`)(
    { IntersectionObserver: Observer }, Observer, fetchPreview, () => null, {}, 0, () => 0);
  const card = (slug) => ({ dataset: { pv: slug }, isConnected: true, closest: () => true });
  const cards = ['a', 'b', 'c', 'd'].map(card);
  seen(cards.map((target) => ({ target, isIntersecting: true })));
  assert.deepEqual(read, ['a', 'b']);
  seen([{ target: cards[2], isIntersecting: false }]);
  holdPreviews('b');
  assert.deepEqual(stopped, ['a']);
  seen([{ target: { dataset: { pv: 'page' }, isConnected: true, closest: () => null }, isIntersecting: true }]);
  assert.deepEqual(read, ['a', 'b', 'page'], 'the file page is read at once, and no card while the line is held');
});

test('a cached card rechecks the picture version when it comes near', () => {
  const cache = new Map([['a', { v: '1', url: 'ready' }]]);
  const shown = [], queued = [];
  const observer = { observe: (img) => queued.push(img), unobserve() {} };
  const pictures = /const savedPictures = [^]*?(?=function wirePreviews)/.exec(source)[0];
  const seen = new Function('PV', 'pvObserver', 'IntersectionObserver', 'qs', 'showPreview', `${pictures}; return pictureObserver;`)(
    cache, observer, class { constructor(callback) { return callback; } }, (_, card) => card.img, (img) => shown.push(img));
  const img = { dataset: { pv: 'a', v: '1' } };
  const target = { isConnected: true, img };
  // A card that lost its image must not block the next one in the same batch.
  const empty = { isConnected: true, img: null };
  seen([{ target: empty, isIntersecting: true }, { target, isIntersecting: true }], observer);
  assert.deepEqual(shown, [img]);
  cache.set('a', { v: '2', url: 'changed' });
  seen([{ target, isIntersecting: true }], observer);
  assert.deepEqual(queued, [img]);
  assert.equal(shown.length, 1);
});
