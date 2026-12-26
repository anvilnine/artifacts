import test from 'node:test';
import assert from 'node:assert/strict';
import { pinExpiry } from '../lib/pins.js';

test('a pin needs a finite future deadline, even on a server allowing permanent links', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const day = 86400000;
  assert.equal(pinExpiry(undefined, day, now), '2026-01-02T00:00:00.000Z');
  assert.throws(() => pinExpiry('2026-01-02T00:00:00.001Z', day, now), { status: 400 });
  for (const value of ['never', null, new Date(now).toISOString()]) {
    assert.throws(() => pinExpiry(value, Infinity, now), { status: 400 });
  }
});
