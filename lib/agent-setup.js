// Finds the coding agents on this computer and adds, reads back and removes their `dropkiln` entry.
// The entry starts the local bridge (lib/mcp-stdio.js) with the id of a saved connection, so no
// agent file ever holds a key. An entry counts as ours only when it names one of our connections.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { addEntry, parseJsonc, removeEntry, setField } from './jsonc-edit.js';
import { replaceFile } from './profiles.js';

export const ENTRY = 'dropkiln';
const SKILL = 'dropkiln-publish';
const SKILL_SOURCE = new URL(`../.agents/skills/${SKILL}/SKILL.md`, import.meta.url);

const readText = (file) => fs.readFile(file, 'utf8').catch((err) => {
  if (err.code === 'ENOENT') return null;
  throw err;
});
const exists = (file) => fs.lstat(file).then(() => true, () => false);

// Absolute PATH folders only, and never a program or folder that every user can write to. A link counts
// with the folder it leads to as well.
export async function findProgram(name, env) {
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    try {
      await fs.access(file, constants.X_OK);
      const real = await fs.realpath(file);
      const [target, ...folders] = await Promise.all([real, dir, path.dirname(real)].map((p) => fs.stat(p)));
      if (target.isFile() && ![target, ...folders].some(({ mode }) => mode & 0o002)) return file;
    } catch { /* not here */ }
  }
  return null;
}

// No shell, no input, and what it prints never reaches the terminal.
function run(ctx, file, args, env = {}, input = '') {
  return new Promise((resolve) => {
    const child = execFile(file, args, {
      cwd: ctx.home, env: { ...ctx.env, ...env }, timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout) => resolve({ ok: !err, stdout }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const stdio = (entry, off = false) => entry && { command: entry.command, args: entry.args ?? [], env: entry.env, off };

// `where` is the config folder the entry went into. It is saved, so a later disconnect from a shell
// with other settings still looks in the right place.
const claudeCode = {
  id: 'claude-code',
  name: 'Claude Code',
  program: 'claude',
  where: (ctx) => ctx.env.CLAUDE_CONFIG_DIR || null,
  skills: (ctx) => path.join(ctx.env.CLAUDE_CONFIG_DIR || path.join(ctx.home, '.claude'), 'skills'),
  removeHint: 'claude mcp remove dropkiln --scope user',
  async entry(ctx, where) {
    const older = path.join(where ?? path.join(ctx.home, '.claude'), '.config.json');
    const text = await readText(older) ?? await readText(path.join(where ?? ctx.home, '.claude.json'));
    return text && JSON.parse(text).mcpServers?.[ENTRY];
  },
  read: async (ctx, where) => stdio(await claudeCode.entry(ctx, where)),
  // Claude Code saves this file all the time, so only its own commands change it. On stdin, because
  // the options can hold a secret of the person's own.
  async repair(ctx, where, { command, args }) {
    const old = await this.entry(ctx, where);
    const put = async (entry) => {
      await run(ctx, ctx.programs['claude-code'], ['mcp', 'add-json', '--scope', 'user', ENTRY, '-'], { CLAUDE_CONFIG_DIR: where ?? undefined }, JSON.stringify(entry));
      const now = await this.entry(ctx, where);
      return Object.entries(entry).every(([field, value]) => isDeepStrictEqual(now?.[field], value));
    };
    await this.remove(ctx, where);
    if (!await put({ ...old, command, args })) await put(old);
  },
  add: (ctx, where, { command, args }) => run(ctx, ctx.programs['claude-code'],
    ['mcp', 'add', '--scope', 'user', '--transport', 'stdio', ENTRY, '--', command, ...args], { CLAUDE_CONFIG_DIR: where ?? undefined }),
  remove: (ctx, where) => run(ctx, ctx.programs['claude-code'],
    ['mcp', 'remove', ENTRY, '--scope', 'user'], { CLAUDE_CONFIG_DIR: where ?? undefined }),
};

const codex = {
  id: 'codex',
  name: 'Codex',
  program: 'codex',
  where: (ctx) => ctx.env.CODEX_HOME || null,
  skills: (ctx) => path.join(ctx.home, '.agents', 'skills'),
  removeHint: 'codex mcp remove dropkiln',
  async entry(ctx, where) {
    const { ok, stdout } = await run(ctx, ctx.programs.codex, ['mcp', 'list', '--json'], { CODEX_HOME: where ?? undefined });
    if (!ok) throw new Error('codex mcp list failed');
    return JSON.parse(stdout).find((server) => server.name === ENTRY);
  },
  async read(ctx, where) {
    const entry = await this.entry(ctx, where);
    return stdio(entry?.transport, entry?.enabled === false);
  },
  // `codex mcp add` would drop every option on the entry. So only the two lines it wrote itself are
  // changed, and Codex has to read the rest as before.
  async repair(ctx, where, { command, args }) {
    const file = path.join(where ?? path.join(ctx.home, '.codex'), 'config.toml');
    const old = await this.entry(ctx, where);
    const before = await fs.readFile(file, 'utf8');
    await editFile(file, (text) => {
      const [, head, body] = /^([\s\S]*?^\[mcp_servers\.dropkiln\][^\n]*\n)([\s\S]*?)(?=^\s*\[|$(?![\s\S]))/m.exec(text) ?? [];
      const command1 = /^command = "[^"\\\n]*"/m;
      const args1 = /^args = \["[^\]\\\n]*"\]/m;
      if (!body || !command1.test(body) || !args1.test(body)) throw new Error('written in another way');
      const changed = body.replace(command1, () => `command = ${JSON.stringify(command)}`)
        .replace(args1, () => `args = [${args.map((arg) => JSON.stringify(arg)).join(', ')}]`);
      return head + changed + text.slice(head.length + body.length);
    });
    const now = await this.entry(ctx, where).catch(() => null);
    if (!isDeepStrictEqual(now, { ...old, transport: { ...old.transport, command, args } })) await editFile(file, () => before);
  },
  // `codex mcp add` replaces an entry without asking, so setUp() always reads first.
  add: (ctx, where, { command, args }) => run(ctx, ctx.programs.codex,
    ['mcp', 'add', ENTRY, '--', command, ...args], { CODEX_HOME: where ?? undefined }),
  remove: (ctx, where) => run(ctx, ctx.programs.codex, ['mcp', 'remove', ENTRY], { CODEX_HOME: where ?? undefined }),
};

// Edited here: `opencode mcp add` moves comments around and there is no command to remove one.
const opencode = {
  id: 'opencode',
  name: 'OpenCode',
  program: 'opencode',
  where: (ctx) => path.join(ctx.env.XDG_CONFIG_HOME || path.join(ctx.home, '.config'), 'opencode'),
  // OpenCode reads its settings from somewhere else then.
  unsupported: (ctx) => ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG_CONTENT'].some((key) => ctx.env[key]),
  steps: ({ command, args }) => [
    'Add this under "mcp" in the settings file you use:',
    `${JSON.stringify(ENTRY)}: ${JSON.stringify({ type: 'local', command: [command, ...args] })}`,
  ],
  skills: (ctx) => path.join(ctx.home, '.agents', 'skills'),
  async find(where) {
    const files = [];
    for (const name of ['opencode.jsonc', 'opencode.json', 'config.json']) {
      const file = path.join(where, name);
      const text = await readText(file);
      if (text !== null) files.push({ file, text, value: parseJsonc(text).value });
    }
    return { files, holder: files.find(({ value }) => value.mcp?.[ENTRY]) };
  },
  async read(ctx, where) {
    const entry = (await this.find(where)).holder?.value.mcp[ENTRY];
    const [command, ...args] = Array.isArray(entry?.command) ? entry.command : [];
    return entry && { command, args, env: entry.environment, off: entry.enabled === false };
  },
  async repair(ctx, where, { command, args }) {
    const { holder } = await this.find(where);
    await editFile(holder.file, (text) => setField(text, 'mcp', ENTRY, 'command', [command, ...args]));
  },
  async add(ctx, where, { command, args }) {
    const entry = { type: 'local', command: [command, ...args] };
    const [current] = (await this.find(where)).files;
    if (current) {
      await editFile(current.file, (text) => addEntry(text, 'mcp', ENTRY, entry));
      return { ok: true, made: current.value.mcp ? null : 'mcp' };
    }
    await fs.mkdir(where, { recursive: true });
    const settings = { $schema: 'https://opencode.ai/config.json', mcp: { [ENTRY]: entry } };
    await fs.writeFile(path.join(where, 'opencode.jsonc'), `${JSON.stringify(settings, null, 2)}\n`, { flag: 'wx' });
    return { ok: true, made: 'mcp' };
  },
  async remove(ctx, where, made) {
    const { holder } = await this.find(where);
    await editFile(holder.file, (text) => removeEntry(text, 'mcp', ENTRY, { dropParent: made === 'mcp' }));
    return { ok: true };
  },
};

export const AGENTS = [claudeCode, codex, opencode];

// Real runs of these could not be kept away from the owner's sign-in, or never reached a session,
// so the person adds the entry.
export const MANUAL = [
  {
    id: 't3-code',
    name: 'T3 Code',
    found: (ctx) => exists(path.join(ctx.env.T3CODE_HOME || path.join(ctx.home, '.t3'), 'userdata')),
    steps: ({ command, args }) => [
      `Open Settings > Tools and add a server named ${ENTRY} that runs this command:`,
      [command, ...args].map((part) => (/^[\w./-]+$/.test(part) ? part : `'${part.replaceAll("'", "'\\''")}'`)).join(' '),
    ],
  },
  {
    id: 'cursor',
    name: 'Cursor',
    found: async (ctx) => await exists(path.join(ctx.home, '.cursor')) || Boolean(await findProgram('cursor', ctx.env)),
    steps: ({ command, args }) => [
      'Add this under "mcpServers" in ~/.cursor/mcp.json:',
      `${JSON.stringify(ENTRY)}: ${JSON.stringify({ command, args })}`,
    ],
  },
];

// Keeps the file's mode and follows a link to the real file, as people link their settings from
// elsewhere. Gives up when somebody else saved the file in between.
async function editFile(file, change) {
  const real = await fs.realpath(file);
  const [before, { mode }] = await Promise.all([fs.readFile(real, 'utf8'), fs.stat(real)]);
  const after = change(before);
  if (after !== before) await replaceFile(real, after, mode & 0o777, before);
}

const idOf = (entry) => (entry?.args?.[1] === 'mcp-stdio' ? entry.args[2] : undefined);
const equal = (a, b) => a.command === b.command && a.args.length === b.args.length && a.args.every((arg, i) => arg === b.args[i]);

// free, ours, old (ours, but the program moved), other (another saved connection), taken or unreadable
export async function inspect(ctx, agent, where, wanted, savedIds = []) {
  let entry;
  try { entry = await agent.read(ctx, where); } catch { return 'unreadable'; }
  if (!entry) return 'free';
  if (idOf(entry) === idOf(wanted)) return equal(entry, wanted) ? 'ours' : 'old';
  return savedIds.includes(idOf(entry)) ? 'other' : 'taken';
}

// `off` says that the person turned the entry off, which stays so.
export async function setUp(ctx, agent, where, wanted) {
  const before = await inspect(ctx, agent, where, wanted);
  if (!['ours', 'old', 'free'].includes(before)) return { ok: false, state: before };
  let made = null;
  try {
    if (before === 'old') await agent.repair(ctx, where, wanted);
    else if (before === 'free') ({ made = null } = await agent.add(ctx, where, wanted));
  } catch { /* the read below decides */ }
  let state = await inspect(ctx, agent, where, wanted);
  // An older Claude Code has no way to put the options back.
  const lost = before === 'old' && state === 'free';
  if (lost) {
    await agent.add(ctx, where, wanted).catch(() => {});
    state = await inspect(ctx, agent, where, wanted);
  }
  const off = state === 'ours' && (await agent.read(ctx, where).catch(() => null))?.off;
  return { ok: state === 'ours', already: before === 'ours', state, made, off, lost };
}

// gone, changed (somebody else's entry sits there now, left alone) or stuck
export async function takeDown(ctx, agent, where, wanted, made) {
  const before = await inspect(ctx, agent, where, wanted);
  if (before === 'free') return 'gone';
  if (before === 'taken' || before === 'other') return 'changed';
  if (before === 'unreadable') return 'stuck';
  try { await agent.remove(ctx, where, made); } catch { /* the read below decides */ }
  return await inspect(ctx, agent, where, wanted) === 'free' ? 'gone' : 'stuck';
}

const digest = (text) => createHash('sha256').update(text).digest('hex');

// Returns what to remember, or null when a skill with this name is already there.
export async function addSkill(root, ownedPaths) {
  const text = await fs.readFile(SKILL_SOURCE, 'utf8');
  const dir = path.join(root, SKILL);
  const file = path.join(dir, 'SKILL.md');
  if (await exists(dir)) return ownedPaths.includes(file) ? { path: file, sha256: digest(text) } : null;
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(dir);
  await fs.writeFile(file, text, { flag: 'wx' });
  return { path: file, sha256: digest(text) };
}

// Only when nobody edited it since.
export async function removeSkill(skill) {
  const text = await readText(skill.path).catch(() => null);
  if (text === null) return 'gone';
  if (digest(text) !== skill.sha256) return 'changed';
  await fs.rm(skill.path);
  await fs.rmdir(path.dirname(skill.path)).catch(() => {});
  return 'gone';
}
