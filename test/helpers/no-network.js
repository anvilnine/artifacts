// Preloaded with --import into a process under test. It refuses every connection and name lookup
// that would leave this computer, and every other program, which it could not watch. Each try is
// written to NO_NETWORK_LOG, so one the code catches and ignores still shows.
import childProcess from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import path from 'node:path';

const LOG = process.env.NO_NETWORK_LOG;
if (!LOG) throw new Error('NO_NETWORK_LOG has to name a file');

const note = (line) => appendFileSync(LOG, `${line}\n`);
const isLocal = (host) => !host || host === 'localhost' || host === '::1' || /^(::ffff:)?127\.\d+\.\d+\.\d+$/.test(host);
const refused = (line) => {
  note(line);
  return Object.assign(new Error(`no network in this test: ${line}`), { code: 'ENETUNREACH' });
};

// Every TCP and TLS connection, fetch and http included, ends here.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  // A path is a socket file on this computer.
  let to = null;
  if (typeof first === 'object' && first !== null) to = first.path ? null : first;
  else if (/^\d+$/.test(String(first))) to = { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
  if (!to || isLocal(to.host)) return connect.apply(this, args);
  const err = refused(`connect ${to.host}:${to.port}`);
  process.nextTick(() => this.destroy(err));
  return this;
};

for (const [api, promised] of [
  [dns, false], [dns.Resolver.prototype, false], [dns.promises, true], [dns.promises.Resolver.prototype, true],
]) {
  for (const method of Object.getOwnPropertyNames(api).filter((name) => /^(lookup|resolve|reverse)/.test(name))) {
    const real = api[method];
    api[method] = function (...args) {
      if (method === 'lookup' && (isLocal(args[0]) || net.isIP(args[0]))) return real.apply(this, args);
      const err = refused(`lookup ${args[0]}`);
      if (promised) return Promise.reject(err);
      process.nextTick(args.at(-1), err);
    };
  }
}

for (const method of ['connect', 'send']) {
  const real = dgram.Socket.prototype[method];
  dgram.Socket.prototype[method] = function (...args) {
    const host = args.slice(method === 'send' ? 1 : 0).find((arg) => typeof arg === 'string');
    if (isLocal(host)) return real.apply(this, args);
    const err = refused(`udp ${host}`);
    const done = args.at(-1);
    if (typeof done === 'function') process.nextTick(done, err);
  };
}

// A forked Node script takes this file with it, even one started with an environment of its own,
// as the React compiler is.
const fork = childProcess.fork;
childProcess.fork = (script, args, options) => {
  if (!Array.isArray(args)) [args, options] = [[], args];
  return fork(script, args, {
    ...options,
    execArgv: [...(options?.execArgv ?? process.execArgv), '--import', import.meta.url],
    env: { ...(options?.env ?? process.env), NO_NETWORK_LOG: LOG },
  });
};
for (const method of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']) {
  childProcess[method] = (command) => {
    throw refused(`program ${command}`);
  };
}

// Named imports of the functions above have to see the new ones.
syncBuiltinESMExports();
note(`watching ${path.basename(process.argv[1] ?? '')}`);
