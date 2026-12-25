# Adding a setup recipe for an agent

A recipe tells someone how to let their tool publish to their server. There are two places for one:

| Place | What the person gets | Needed |
| --- | --- | --- |
| The **Connect** screen in the dashboard | A finished command or file, with the address and a key in it | For every tool |
| `artifacts connect` in a terminal | The same without copying a key | Only if the tool can run a local command as an MCP server |

The worked example is Cursor, which has both. Its `artifacts connect` part prints the steps and
changes no file.

An agent or chat app qualifies when it speaks MCP over HTTP and can send an `Authorization` header.
Take the steps from the tool's own documentation and try them with the real tool before you send
them. Say in the pull request which version you tried.

## The Connect screen

1. Add an entry to `TOOLS` in [public/dashboard/connect.js](../public/dashboard/connect.js), with a
   comment that links the page its steps come from. Cursor's entry has:
   - `name` and `from`: what the tool is called.
   - `head` and `then`: the heading of the step, and what to do after it.
   - `parts(c)`: what to copy. `c.server` is the name of the server, `c.mcp` its address and `c.key`
     the key. Put all of them in, so there is nothing left to fill in. No prompt signs or comment
     lines in a command.
   - `help(c)`: the things that go wrong, each with its fix.
   - `reach`: only for a tool that connects from the internet. `https` or `public`.
2. Add its radio button to the `conTools` group in `public/index.html`. The `value` is the key of
   your entry.
3. Add its name to the `words` of the `cmd:setup` command in `public/dashboard/palette.js`.

## `artifacts connect`

Both kinds live in [lib/agent-setup.js](../lib/agent-setup.js). The entry they add starts the local
bridge with the id of a saved connection, so no file of the tool holds a key.

**Steps by hand** is the safe start. Add an object to `MANUAL`:

```js
{
  id: 'cursor',
  name: 'Cursor',
  found: async (ctx) => await exists(path.join(ctx.home, '.cursor')) || Boolean(await findProgram('cursor', ctx.env)),
  steps: ({ command, args }) => [
    'Add this under "mcpServers" in ~/.cursor/mcp.json:',
    `${JSON.stringify(ENTRY)}: ${JSON.stringify({ command, args })}`,
  ],
}
```

`found` says whether the tool is on this computer. `steps` answers the lines to print. `--only` and
the doctor learn the new name from this list.

**Set up for the person** means writing into another program's settings, so it needs an
[issue](../CONTRIBUTING.md#before-you-start) first. An entry in `AGENTS` has `id`, `name`, `program`,
`where`, `skills`, `read`, `add`, `remove` and `repair`, and `removeHint` when the tool has a command
that removes an entry. The rules:

- Prefer the tool's own command over editing its file.
- Read before you write. An entry that someone else made is left alone.
- Change only what `connect` added, and keep comments and the file's mode.
- Never print or store a key in the tool's file.

Also add the id to `CONNECTS` in `public/dashboard/connect.js`, so the screen offers the one command,
and to `ORDER` in [lib/doctor.js](../lib/doctor.js), so the doctor prints it in place.
`lib/connect-cli.js` and `lib/doctor.js` treat `codex` and `opencode` apart in places. Search both
for those names and decide what your tool needs.

## Tests and documentation

- A tool set up automatically needs cases in [test/connect-cli.test.js](../test/connect-cli.test.js):
  a first run, a second run, an entry that belongs to someone else, and `disconnect`. The tests use
  stand-in programs in a temporary home folder, never your own settings.
- A recipe with steps only needs no test.
- [docs/mcp.md](mcp.md): a section or a line for the tool.
- [docs/cli.md](cli.md#connect-your-agents): the list of tools and the `--only` names.
- `CHANGELOG.md`, under Unreleased.
