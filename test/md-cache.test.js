import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createMdCache } from '../lib/md-cache.js';

test('gzip gives up space before either of two UTF-8 renders', () => {
  const cache = createMdCache(10);
  const first = cache.render('a|1', () => '🌊');
  const second = cache.render('b|1', () => 'bbbb');
  assert.equal(cache.render('a|1', assert.fail), first);
  const stream = new EventEmitter();
  cache.capture(first, stream);
  stream.emit('data', Buffer.from('zip'));
  stream.emit('end');
  stream.emit('close');
  assert.equal(cache.render('a|1', assert.fail).gzip, undefined);
  assert.equal(cache.render('b|1', assert.fail), second);
  cache.drop('a');
  cache.render('large|1', () => '123456');
  assert.equal(cache.render('b|1', assert.fail), second);
});

test('cycling through reports that fit without gzip renders each one only once', () => {
  const cache = createMdCache(48 * 1024);
  let builds = 0;
  for (let pass = 0; pass < 3; pass++) {
    for (let id = 0; id < 6; id++) {
      const page = cache.render(id + '|1', () => { builds++; return 'x'.repeat(7680); });
      if (page.gzip) continue;
      const stream = new EventEmitter();
      cache.capture(page, stream);
      stream.emit('data', Buffer.alloc(533));
      stream.emit('end');
    }
  }
  assert.equal(builds, 6);
});

test('Unicode pages keep the same render capacity without adding gzip above the byte limit', () => {
  const cache = createMdCache(10);
  const first = cache.render('a|1', () => '月'.repeat(5));
  const second = cache.render('b|1', () => 'night');
  const stream = new EventEmitter();
  cache.capture(second, stream);
  assert.deepEqual(stream.eventNames(), []);
  assert.equal(cache.render('a|1', assert.fail), first);
  assert.equal(cache.render('b|1', assert.fail), second);
  cache.drop('a');
  cache.capture(second, stream);
  stream.emit('data', Buffer.from('zip'));
  stream.emit('end');
  assert.deepEqual(second.gzip, Buffer.from('zip'));
  cache.render('c|1', () => 'light');
  assert.equal(cache.render('b|1', assert.fail), second);
});

test('one render larger than the budget stays until another page replaces it', () => {
  const cache = createMdCache(10);
  const report = cache.render('report|1', () => 'large report');
  assert.equal(cache.render('report|1', assert.fail), report);
  cache.render('note|1', () => 'note');
  assert.notEqual(cache.render('report|1', () => 'new report'), report);
});

test('a gzip copy too large for the budget cannot interfere with a later capture', () => {
  const cache = createMdCache(10);
  const page = cache.render('a|1', () => 'aaaa');
  const large = new EventEmitter();
  cache.capture(page, large);
  large.emit('data', Buffer.from('1234'));
  large.emit('data', Buffer.from('5678'));
  assert.deepEqual(large.eventNames(), []);
  const retry = new EventEmitter();
  cache.capture(page, retry);
  large.emit('data', Buffer.from('9'));
  large.emit('end');
  large.emit('close');
  retry.emit('data', Buffer.from('ok'));
  retry.emit('end');
  assert.deepEqual(cache.render('a|1', assert.fail).gzip, Buffer.from('ok'));
});

test('a late gzip cannot repopulate an evicted or replaced render, even for the same key', () => {
  for (const evict of [true, false]) {
    const cache = createMdCache(10);
    const old = cache.render('a|1', () => 'aaaa');
    const late = new EventEmitter();
    cache.capture(old, late);
    late.emit('data', Buffer.from('old'));
    if (evict) cache.render('b|1', () => 'bbbbbbb');
    else cache.drop('a');
    assert.deepEqual(late.eventNames(), []);
    const current = cache.render('a|1', () => 'aaaa');
    late.emit('data', Buffer.from('tail'));
    late.emit('end');
    late.emit('close');
    assert.equal(current.gzip, undefined);
    cache.render('c|1', () => 'cccccc');
    assert.equal(cache.render('a|1', assert.fail), current);
  }
});

test('only one stream collects gzip and a premature close releases its bytes for a retry', () => {
  const cache = createMdCache(10);
  const page = cache.render('a|1', () => 'aaaa');
  const aborted = new EventEmitter();
  const other = new EventEmitter();
  cache.capture(page, aborted);
  aborted.emit('data', Buffer.from('part'));
  cache.capture(page, other);
  other.emit('data', Buffer.from('other'));
  other.emit('end');
  assert.equal(page.gzip, undefined);
  aborted.emit('close');
  assert.deepEqual(aborted.eventNames(), []);
  const retry = new EventEmitter();
  cache.capture(page, retry);
  retry.emit('data', Buffer.from('one'));
  retry.emit('data', Buffer.from('two'));
  retry.emit('end');
  assert.deepEqual(retry.eventNames(), []);
  assert.deepEqual(cache.render('a|1', assert.fail).gzip, Buffer.from('onetwo'));
});
