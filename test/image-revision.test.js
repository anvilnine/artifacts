import assert from 'node:assert/strict';
import test from 'node:test';
import { createImageFrameRevision } from '../lib/image-revision.js';
import { contentRevision } from '../lib/revision.js';

const meta = { slug: 'photo', type: 'image' };
const revision = value => contentRevision('image', Buffer.from(value));
const image = value => ({ bytes: Buffer.from(value), fingerprint: `"${value}"`, size: value.length });

test('a same-size replacement between HEAD and GET uses the tag that came with the bytes', async () => {
  let current = image('one');
  const calls = [];
  const read = createImageFrameRevision({
    async head() {
      calls.push('HEAD');
      return current;
    },
    async get(key, options) {
      assert.equal(key, 'photo/source.image');
      assert.equal(options.buffered, true);
      calls.push('GET');
      if (current.fingerprint === '"two"') return image('new');
      return current;
    },
  });
  assert.equal(await read(meta), revision('one'));
  assert.equal(await read(meta), revision('one'));
  current = image('two');
  assert.equal(await read(meta), revision('new'));
  current = image('new');
  assert.equal(await read(meta), revision('new'));
  assert.deepEqual(calls, ['GET', 'HEAD', 'HEAD', 'GET', 'HEAD']);
});

test('weak, missing or malformed tags and inconsistent sizes cannot validate an image', async () => {
  for (const invalid of [{ fingerprint: 'W/"one"' }, { fingerprint: undefined }, { fingerprint: 'one' },
    { fingerprint: '"one", "two"' }, { size: undefined }, { size: 4 }]) {
    let current = { ...image('one'), ...invalid };
    const read = createImageFrameRevision({
      async head() { return current; },
      async get() { return current; },
    });
    assert.equal(await read(meta), revision('one'));
    current.bytes = Buffer.from('two');
    assert.equal(await read(meta), revision('two'));
    current = image('one');
    assert.equal(await read(meta), revision('one'));
    current = { ...current, ...invalid, bytes: Buffer.from('new') };
    assert.equal(await read(meta), revision('new'));
  }
});

test('failed checks and reads never return the old revision or poison a retry', async () => {
  const store = {
    async head() { throw new Error('HEAD unavailable'); },
    async get() { return image('one'); },
  };
  const read = createImageFrameRevision(store);
  assert.equal(await read(meta), revision('one'));
  store.get = async () => image('two');
  assert.equal(await read(meta), revision('two'));
  store.head = async () => image('new');
  store.get = async () => { throw new DOMException('cancelled', 'AbortError'); };
  await assert.rejects(read(meta), { name: 'AbortError' });
  store.get = async () => null;
  assert.equal(await read(meta), null);
  store.get = async () => image('new');
  assert.equal(await read(meta), revision('new'));
  store.head = async () => { throw new DOMException('timed out', 'TimeoutError'); };
  await assert.rejects(read(meta), { name: 'TimeoutError' });
});
