// POST /api/auth/setup is open to anyone, so these cover who it must turn away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server.js';

test('a stranger cannot claim an instance that has keys but no admin', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const minted = await srv.api('POST', '/api/keys', { name: 'ci', scopes: ['full'] });
  assert.equal(minted.status, 201);

  const claim = await fetch(`${srv.base}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'stranger', password: 'stranger-password' }),
  });
  assert.equal(claim.status, 409);
  assert.equal(claim.headers.get('set-cookie'), null);

  const session = await srv.api('GET', '/api/auth/session').then((r) => r.json());
  assert.equal(session.needsSetup, true);

  // The refusal has to reach the auth log, or nobody sees the attempt.
  const logged = srv.output().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
  assert.ok(logged.some((l) => l.event === 'setup' && l.outcome === 'fail' && l.username === 'stranger'));
});
