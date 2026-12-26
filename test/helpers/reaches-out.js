// Tries each way out of this computer, for the test that proves no-network.js sees them all. The
// names end in .invalid and the number is one set aside for examples, so nothing can arrive.
import { execFile, fork } from 'node:child_process';
import dgram from 'node:dgram';
import { lookup, resolve4 } from 'node:dns/promises';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const quiet = () => {};

if (process.argv[2] === 'child') {
  await fetch('http://child.invalid/').catch(quiet);
} else {
  await fetch('https://fetch.invalid/').catch(quiet);
  await lookup('lookup.invalid').catch(quiet);
  await resolve4('resolve.invalid').catch(quiet);
  await new Promise((done) => net.connect(80, '192.0.2.1').on('error', done).on('connect', done));
  const udp = dgram.createSocket('udp4');
  await new Promise((done) => udp.send('x', 53, 'udp.invalid', done));
  udp.close();
  try {
    execFile('curl', ['--version'], quiet);
  } catch {
    // Refused, as it should be.
  }
  fork(fileURLToPath(import.meta.url), ['child'], { env: {}, execArgv: [] });
}
