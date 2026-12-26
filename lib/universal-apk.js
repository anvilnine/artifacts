import { execFile } from 'node:child_process';
import { access, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { appMaxBytes, inspectAppBuild } from './app-build.js';
import { ApiError } from './errors.js';
import { readZipEntry } from './zip-entry.js';

const require = createRequire(import.meta.url);

const run = promisify(execFile);
let building = false;

export async function buildUniversalApk(bundle) {
  const { BUNDLETOOL_JAR, AAB_KEYSTORE, AAB_KEY_ALIAS, AAB_KEYSTORE_PASSWORD_FILE } = process.env;
  if (!BUNDLETOOL_JAR) return undefined;
  if (!AAB_KEYSTORE || !AAB_KEY_ALIAS || !AAB_KEYSTORE_PASSWORD_FILE) {
    throw new Error('bundletool requires AAB_KEYSTORE, AAB_KEY_ALIAS and AAB_KEYSTORE_PASSWORD_FILE');
  }
  if (building) throw new ApiError(429, 'another Android App Bundle is being converted. Retry shortly.', 'too_many_requests', 30);
  building = true;
  let dir;
  try {
    const jar = path.resolve(BUNDLETOOL_JAR);
    const keystore = path.resolve(AAB_KEYSTORE);
    const password = path.resolve(AAB_KEYSTORE_PASSWORD_FILE);
    await Promise.all([access(jar), access(keystore), access(password)]);
    dir = await mkdtemp(path.join(tmpdir(), 'dropkiln-aab-'));
    const input = path.join(dir, 'build.aab');
    const output = path.join(dir, 'build.apks');
    await writeFile(input, bundle);
    try {
      await run('java', [
        '-Xmx512m', '-XX:ActiveProcessorCount=2', `-Djava.io.tmpdir=${dir}`, '-jar', jar,
        'build-apks', '--mode=universal', `--bundle=${input}`, `--output=${output}`,
        `--ks=${keystore}`, `--ks-key-alias=${AAB_KEY_ALIAS}`, `--ks-pass=file:${password}`, `--key-pass=file:${password}`,
      ], {
        cwd: dir,
        env: { PATH: process.env.PATH },
        timeout: 90_000,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024,
      });
    } catch (err) {
      if (err.killed) throw new ApiError(422, 'universal APK conversion timed out');
      if (typeof err.code === 'number') {
        throw new ApiError(422, 'bundletool could not build a universal APK. Check the bundle and server signing configuration.');
      }
      throw new Error(`bundletool could not run (${err.code || 'unknown error'})`);
    }
    const limit = appMaxBytes();
    const tooBig = 'the generated universal APK exceeds APP_MAX_MB';
    if ((await stat(output)).size > limit + 4 * 1024 * 1024) throw new ApiError(413, tooBig);
    const AdmZip = require('adm-zip');
    const entry = new AdmZip(output).getEntry('universal.apk');
    if (!entry) throw new ApiError(422, 'bundletool did not produce a universal APK');
    if (entry.header.size > limit) throw new ApiError(413, tooBig);
    const bytes = readZipEntry(entry, limit, tooBig);
    const { app: { size, sha256 } } = inspectAppBuild(bytes, { expect: 'apk' });
    return { bytes, size, sha256 };
  } finally {
    building = false;
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
