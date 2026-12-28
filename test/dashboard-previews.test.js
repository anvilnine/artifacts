// Card previews on a slow line: they must not stand in front of what the person asked for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
const code = /const PREVIEWS = [^]*?(?=function wirePreviews)/.exec(source)[0];

function previewQueue(files = {}) {
  const read = [], stopped = [];
  const finish = new Map();
  let seen;
  class Observer {
    constructor(callback) { seen = callback; }
    unobserve() {}
  }
  const fetchPreview = (img, signal) => new Promise((resolve) => {
    read.push(img.dataset.pv);
    finish.set(img.dataset.pv, resolve);
    signal?.addEventListener('abort', () => { stopped.push(img.dataset.pv); resolve(); });
  });
  const { holdPreviews } = new Function('window', 'IntersectionObserver', 'showPreview', 'bySlug', 'CARD_PAGE', 'lineBusy', 'setTimeout', 'innerHeight', `${code}; return { holdPreviews };`)(
    { IntersectionObserver: Observer }, Observer, fetchPreview, (slug) => files[slug], {}, 0, () => 0, 720);
  return { read, stopped, seen, finish, holdPreviews };
}

function card(slug) {
  return {
    dataset: { pv: slug }, isConnected: true, top: 0,
    closest() { return this; },
    getBoundingClientRect() { return { top: this.top, bottom: this.top + 100, height: 100 }; },
  };
}

test('two card previews at a time, what left the screen is not read, and an opened file takes over', () => {
  const { read, stopped, seen, holdPreviews } = previewQueue();
  const cards = ['a', 'b', 'c', 'd'].map(card);
  seen(cards.map((target) => ({ target, isIntersecting: true })));
  assert.deepEqual(read, ['a', 'b']);
  seen([{ target: cards[2], isIntersecting: false }]);
  holdPreviews('b');
  assert.deepEqual(stopped, ['a']);
  seen([{ target: { dataset: { pv: 'page' }, isConnected: true, closest: () => null }, isIntersecting: true }]);
  assert.deepEqual(read, ['a', 'b', 'page'], 'the file page is read at once, and no card while the line is held');
});

test('visible pictures pass nearby cards without restarting either offscreen read on a return scroll', async () => {
  const { read, stopped, seen, finish, holdPreviews } = previewQueue({
    large: { preview: { size: 700000 }, image: { bytes: 5000 } },
    picture: { image: { bytes: 15000 } },
    stored: { preview: { size: 20000 } },
  });
  const [near, a, b, large, picture, stored] = ['near', 'a', 'b', 'large', 'picture', 'stored'].map(card);
  const enter = (...cards) => seen(cards.map((target) => ({ target, isIntersecting: true })));
  near.top = 900;
  enter(near, a, b);
  assert.deepEqual(read, ['a', 'b']);
  a.top = -1200;
  enter(large, picture, stored);
  assert.deepEqual(read, ['a', 'b'], 'one read is still on screen');
  b.top = -1200;
  seen([{ target: near, isIntersecting: false }]);
  assert.deepEqual(read, ['a', 'b', 'picture'], 'only one small image gets through');
  finish.get('picture')();
  await Promise.resolve();
  assert.deepEqual(read, ['a', 'b', 'picture', 'stored']);
  a.top = b.top = 0;
  seen([{ target: large, isIntersecting: false }]);
  assert.deepEqual(stopped, []);
  holdPreviews('stored');
  assert.deepEqual(stopped, ['a', 'b'], 'an opened file keeps the extra read');
});
