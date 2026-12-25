// A computer for tests of `connect` and `doctor`: its own home, fake agents and nothing else in PATH.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runConnect } from '../../lib/connect-cli.js';
import { profilesDir } from '../../lib/profiles.js';
import { tmpDir } from './tmp.js';

const CLI = fileURLToPath(new URL('../../cli.js', import.meta.url));

// A throwaway home with fake agents. Nothing here can reach the settings of whoever runs the tests.
export async function computer({ agents = ['claude', 'codex'], platform = 'linux' } = {}) {
  const home = await fs.realpath(await tmpDir('connect-'));
  const bin = path.join(home, 'bin');
  await fs.mkdir(bin);
  await fs.mkdir(path.join(home, '.codex'));
  await fs.writeFile(path.join(bin, 'package.json'), '{"type":"module"}');
  await fs.symlink(process.execPath, path.join(bin, 'node'));
  for (const name of agents) {
    await fs.copyFile(new URL('./fake-agent.js', import.meta.url), path.join(bin, name));
    await fs.chmod(path.join(bin, name), 0o755);
  }
  const env = { HOME: home, PATH: bin };
  const lines = [];
  const opened = [];
  let clock = Date.now();
  const io = {
    env, home, cli: CLI, platform,
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    openBrowser: (url) => opened.push(url),
    checkBridge: async () => true,
    onStop: () => () => {},
  };
  const store = profilesDir({ platform, env, home });
  return {
    home, env, io, opened, store,
    waited: () => clock,
    // Returns { status, text } of this run only.
    async run(command, address, opts = {}, more = {}) {
      lines.length = 0;
      const { realCheck, ...overrides } = { ...io, ...more };
      if (realCheck) delete overrides.checkBridge;
      const status = await runConnect(command, [address], opts, overrides);
      return { status, text: lines.join('\n') };
    },
    async profiles() {
      const names = (await fs.readdir(store).catch(() => [])).filter((name) => name.endsWith('.json'));
      return Promise.all(names.map(async (name) => JSON.parse(await fs.readFile(path.join(store, name), 'utf8'))));
    },
    async entry(agent) {
      const text = await fs.readFile(path.join(home, agent === 'claude' ? '.claude.json' : '.codex/config.toml'), 'utf8').catch(() => '');
      if (agent === 'claude') return text ? JSON.parse(text).mcpServers?.dropkiln : undefined;
      const [, command, args] = /^\[mcp_servers\.dropkiln\][^[]*?^command = (.+)\nargs = (.+)$/m.exec(text) ?? [];
      return command && { type: 'stdio', command: JSON.parse(command), args: JSON.parse(args), env: {} };
    },
    // Every file below home except the saved connection, as one text.
    async everythingElse() {
      const names = await fs.readdir(home, { recursive: true, withFileTypes: true });
      const files = names.filter((entry) => entry.isFile() && !entry.parentPath.startsWith(store));
      return (await Promise.all(files.map((entry) => fs.readFile(path.join(entry.parentPath, entry.name), 'utf8')))).join('\n');
    },
  };
}
