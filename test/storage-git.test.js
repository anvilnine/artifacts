import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import git from 'isomorphic-git';
import { tmpDir } from './helpers/tmp.js';
import { createZipSites, siteRoot } from '../lib/zip-site.js';
import { create } from '../storage/git.js';

for (const kind of ['folder', 'file', 'symlink']) {
  test(`git skips a trash ${kind} during startup and staging`, async (t) => {
    const dir = await tmpDir('artifacts-git-');
    const root = path.join(dir, 'artifacts');
    const trash = path.join(root, '.scratch-trash');
    await fsp.mkdir(path.join(root, 'page'), { recursive: true });
    const outside = await tmpDir('artifacts-outside-');
    const privateFile = path.join(outside, '.meta.json.0e4b1c2d-1111-4222-8333-444455556666.tmp');
    if (kind === 'symlink') {
      await fsp.writeFile(privateFile, 'private');
      await fsp.symlink(outside, trash);
    } else if (kind === 'folder') {
      await fsp.mkdir(trash);
      await fsp.symlink('../page', path.join(trash, 'link'));
    } else {
      await fsp.writeFile(trash, 'private');
    }
    const env = { GIT_WORK_DIR: dir, GIT_REMOTE_URL: 'https://example.invalid/repo' };
    for (const [key, value] of Object.entries(env)) {
      const old = process.env[key];
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
      process.env[key] = value;
    }
    const refs = t.mock.method(git, 'listServerRefs', async () => []);
    t.mock.method(git, 'push', async () => {});
    const reads = t.mock.method(fsp, 'readdir');
    const store = await create();
    await store.put('page/meta.json', '{}');
    await store.flush();
    assert.deepEqual(await git.listFiles({ fs, dir }), ['artifacts/page/meta.json']);
    if (kind === 'symlink') {
      const branch = await git.currentBranch({ fs, dir });
      const oid = await git.resolveRef({ fs, dir, ref: 'HEAD' });
      await git.writeRef({ fs, dir, ref: `refs/remotes/origin/${branch}`, value: oid });
      refs.mock.mockImplementation(() => [{ ref: `refs/heads/${branch}`, oid }]);
      t.mock.method(git, 'fetch', async () => {});
      await create();
      assert.equal(await fsp.readlink(trash), outside);
      assert.equal(await fsp.readFile(privateFile, 'utf8'), 'private');
    }
    assert.ok(!reads.mock.calls.some(({ arguments: [file] }) => path.resolve(file) === trash));
    if (kind !== 'folder') return;

    // A ZIP site owns its own .scratch-trash directories. Both must survive a fresh checkout.
    const meta = { slug: 'page', type: 'zip' };
    const files = ['.scratch-trash/a.css', 'assets/.scratch-trash/b.css'].map(relPath => ({ relPath, data: relPath }));
    await createZipSites(store).publish(null, meta, files);
    const fresh = await tmpDir('artifacts-checkout-');
    await fsp.cp(path.join(dir, '.git'), path.join(fresh, '.git'), { recursive: true });
    await fsp.unlink(path.join(fresh, '.git', 'index'));
    await git.checkout({ fs, dir: fresh, ref: await git.currentBranch({ fs, dir }), force: true });
    for (const { relPath, data } of files) {
      assert.equal(await fsp.readFile(path.join(fresh, 'artifacts', siteRoot(meta), relPath), 'utf8'), data);
    }
    await fsp.symlink('a.css', path.join(root, siteRoot(meta), '.scratch-trash', 'link'));
    await assert.rejects(create, /symlink in rehydrated repo/);
  });
}
