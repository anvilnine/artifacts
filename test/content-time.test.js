// The time of a file's content, and what a server from before it leaves behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { contentProblem, contentUpdatedAt, newContent, newSettings } from '../lib/content-time.js';

test('a settings change keeps the time of the content, also for a record that never had one', () => {
  const meta = { updatedAt: '2026-01-01T00:00:00.000Z' };
  newSettings(meta, '2026-02-02T00:00:00.000Z');
  assert.equal(contentUpdatedAt(meta), '2026-01-01T00:00:00.000Z');
});

test('what an older server wrote over is not believed', () => {
  const meta = { updatedAt: '2026-01-01T00:00:00.000Z' };
  newContent(meta);
  meta.broken = { at: meta.updatedAt, problem: 'Line 1.' };
  assert.equal(contentProblem(meta), 'Line 1.');
  // 1.9.2 publishes new content: it keeps the fields it does not know and moves updatedAt.
  const older = { ...meta, updatedAt: '2026-03-03T00:00:00.000Z' };
  assert.equal(contentUpdatedAt(older), '2026-03-03T00:00:00.000Z');
  assert.equal(contentProblem(older), undefined);
});
