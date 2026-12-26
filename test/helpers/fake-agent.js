#!/usr/bin/env node
// Stands in for the `claude` and `codex` programs: the same commands, the same files and the same
// answer to a taken name (claude refuses, codex overwrites and drops the options). Copied to a
// throwaway PATH folder.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

const claude = basename(process.argv[1]) === 'claude';
const args = process.argv.slice(2);
const file = claude
  ? join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), '.claude.json')
  : join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'config.toml');
appendFileSync(join(homedir(), 'agent-calls.log'), `${JSON.stringify({ args, env: process.env })}\n`);
const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
const verb = args[1];
const [command, ...rest] = args.slice(args.indexOf('--') + 1);

if (existsSync(join(homedir(), `break-${claude ? 'claude' : 'codex'}-${verb}`))) process.exit(1);
if (claude) {
  const settings = text ? JSON.parse(text) : {};
  settings.mcpServers ??= {};
  if (verb.startsWith('add') && settings.mcpServers.dropkiln) process.exit(1);
  if (verb === 'add') settings.mcpServers.dropkiln = { type: 'stdio', command, args: rest, env: {} };
  if (verb === 'add-json') settings.mcpServers.dropkiln = JSON.parse(readFileSync(0, 'utf8'));
  if (verb === 'remove') delete settings.mcpServers.dropkiln;
  if (verb !== 'list') writeFileSync(file, JSON.stringify(settings));
} else {
  const tables = text.split(/^(?=\[)/m);
  const others = tables.filter((table) => !table.startsWith('[mcp_servers.dropkiln]')).join('');
  if (verb === 'add') {
    writeFileSync(file, `${others}[mcp_servers.dropkiln]\ncommand = ${JSON.stringify(command)}\nargs = [${rest.map((arg) => JSON.stringify(arg)).join(', ')}]\n`);
  }
  if (verb === 'remove') writeFileSync(file, others);
  if (verb === 'list') {
    console.log(JSON.stringify(tables.filter((table) => table.startsWith('[mcp_servers.')).map((table) => {
      const { command: program, args: list, url, enabled = true, ...options } = Object.fromEntries(
        [...table.matchAll(/^(\w+) = (.+)$/gm)].map(([, field, value]) => [field, JSON.parse(value)]),
      );
      return { name: /^\[mcp_servers\.(\w+)/.exec(table)[1], enabled, transport: url ? { type: 'http', url } : { type: 'stdio', command: program, args: list }, ...options };
    })));
  }
}
