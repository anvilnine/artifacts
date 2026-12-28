// Connect: pick the tool, then run one command, sign in or make a key, and
// watch the first page arrive.
'use strict';

// ---------------------------------------------------------------------------------------------
// What each tool is given. Every command and file here has the real address and the key, where it
// needs one: no prompt sign, no comment lines, nothing to fill in. Each entry links the page its steps
// were taken from. Check that page before changing one.
// ---------------------------------------------------------------------------------------------
// The name the tool will list this server under: the product name where it can be one.
// A hosted owner has no password here: they sign in somewhere else.
const keySays = () => (S.cfg && S.cfg.hosted ? 'A key lets one tool publish here. You can turn it off any time.' : 'A key lets one tool publish here without your password.');
const mcpName = () => {
  const name = PRODUCT.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return /^[a-z]/.test(name) ? name : 'dropkiln';
};
const CLI = 'npx --yes github:anvilnine/artifacts'; // docs/cli.md
const sampleFile = 'dropkiln-hello.html';
const json = (v) => JSON.stringify(v, null, 2);

const TOOLS = {
  // https://code.claude.com/docs/en/mcp
  'claude-code': {
    name: 'Claude Code', from: 'Claude Code', then: 'Start a new Claude Code session, then ask', head: 'Paste this in your terminal',
    parts: (c) => [
      { kind: 'code', label: 'Terminal', copy: 'Copy command', main: true,
        text: `claude mcp add --transport http --scope user ${c.server} ${c.mcp} --header "Authorization: Bearer ${c.key}"` },
      c.again && { kind: 'more', label: 'Added it before?', parts: [
        { kind: 'code', label: 'Run this first, then the command above', copy: 'Copy', quiet: true,
          text: `claude mcp remove ${c.server} --scope user` },
      ] },
    ],
    help: (c) => [
      ['It says the server already exists', `Run <code>claude mcp remove ${esc(c.server)} --scope user</code>, then paste the command again.`],
      ['<code>claude mcp list</code> says failed to connect, with 401', 'The key was removed, turned off or has ended. Make a new key, remove the server, then paste again.'],
      ['It published, but gave you no link', 'Open the file from your library here and copy its link.'],
    ],
  },
  // https://learn.chatgpt.com/docs/extend/mcp
  codex: {
    name: 'Codex', from: 'Codex', then: 'Start Codex again, then ask', head: 'Paste this in your terminal',
    // `codex mcp add` cannot take a header, and it opens a sign-in by itself where the server has one. So the
    // entry is written into the file. It is taken out first, so that running this twice is safe.
    parts: (c) => [
      { kind: 'code', label: 'Terminal', copy: 'Copy command', main: true,
        text: `codex mcp remove ${c.server}; mkdir -p ~/.codex && printf '\\n[mcp_servers.${c.server}]\\nurl = "${c.mcp}"\\nhttp_headers = { Authorization = "Bearer ${c.key}" }\\n' >> ~/.codex/config.toml` },
      { kind: 'more', label: 'On Windows, or to edit the file yourself', parts: [
        { kind: 'code', label: 'Add to .codex/config.toml', copy: 'Copy lines',
          text: `[mcp_servers.${c.server}]\nurl = "${c.mcp}"\nhttp_headers = { Authorization = "Bearer ${c.key}" }` },
      ] },
    ],
    help: () => [
      ['It says the approval failed or was cancelled', 'Codex asks before it publishes. Use the normal Codex window and allow it. <code>codex exec</code> cannot ask.'],
      ['At start it says the server is unavailable', 'The key was removed, turned off or has ended. Make a new key and paste the command again.'],
      ['Codex stops with “duplicate key”', 'The server is in <code>~/.codex/config.toml</code> twice. Delete one of the two blocks.'],
    ],
  },
  // https://opencode.ai/docs/mcp-servers/
  opencode: {
    name: 'OpenCode', from: 'OpenCode', then: 'Start a new OpenCode session, then ask', head: 'Save this file for OpenCode',
    parts: (c) => [
      { kind: 'code', label: '~/.config/opencode/opencode.json', copy: 'Copy file', main: true,
        text: json({ $schema: 'https://opencode.ai/config.json', mcp: { [c.server]: { type: 'remote', url: c.mcp, oauth: false, headers: { Authorization: `Bearer ${c.key}` } } } }) },
      { kind: 'note', text: `If you already have settings there, add only the “${c.server}” part inside “mcp”.` },
    ],
    help: () => [
      ['<code>opencode mcp list</code> does not show it', 'Check the folder and the name of the file, and that it is complete.'],
      ['It asks you to sign in', 'Keep the line <code>"oauth": false</code>, then start OpenCode again.'],
      ['It is refused with 401', 'The key was removed, turned off or has ended. Make a new key and save the file again.'],
    ],
  },
  // https://github.com/pingdotgg/t3code/blob/main/docs/user/tools.md
  t3: {
    name: 'T3 Code', from: 'T3 Code', then: 'Start a new thread, then ask', head: 'Add these in T3 Code',
    parts: (c) => [
      { kind: 'note', text: 'Open Settings, then Tools, and add an HTTP MCP server. Mark the header as Secret.' },
      { kind: 'values', rows: [
        { label: 'Name', value: c.server },
        { label: 'URL', value: c.mcp },
        { label: 'Header name', value: 'Authorization' },
        { label: 'Header value', value: `Bearer ${c.key}`, main: true },
      ] },
    ],
    help: () => [
      ['The agent does not see the tool', 'Restart the agent session, or start a new thread.'],
      ['It is refused, or asks you to sign in', 'The header value starts with the word Bearer and a space. Paste it again in full.'],
      ['It stopped working after a rename', 'T3 Code keeps the header under the server’s name. Enter it again.'],
    ],
  },
  // https://claude.com/docs/connectors/custom/remote-mcp (ChatGPT takes no key:
  // https://developers.openai.com/plugins/build/auth)
  claude: {
    name: 'Claude.ai', from: 'Claude', then: 'Start a new chat, then ask', head: 'Add these in Claude', reach: 'https',
    parts: (c) => [
      { kind: 'note', html: 'On <a href="https://claude.ai/customize/connectors" target="_blank" rel="noopener">claude.ai, open Connectors</a> and add a custom connector. The desktop app uses the same list.' },
      { kind: 'values', rows: [
        { label: 'Name', value: c.server },
        { label: 'URL', value: c.mcp },
      ] },
      { kind: 'note', text: 'For sign-in choose “No sign-in”, then add this under “Request headers”.' },
      { kind: 'values', rows: [
        { label: 'Header name', value: 'authorization' },
        { label: 'Header value', value: `Bearer ${c.key}`, main: true },
      ] },
      { kind: 'note', text: 'On a team plan, an owner adds the connector.' },
    ],
    help: () => [
      ['Claude cannot reach the server', 'It connects from the internet, not from your computer. The address has to be public and start with https.'],
      ['It is refused with 401', 'The header value starts with the word Bearer and a space, then the key.'],
      ['You need to change the key', 'A connector’s headers cannot be edited. Remove it and add it again.'],
    ],
  },
  // https://cursor.com/docs/mcp
  cursor: {
    name: 'Cursor', from: 'Cursor', then: 'Then ask your agent', head: 'Save this file for Cursor',
    parts: (c) => [
      { kind: 'code', label: '~/.cursor/mcp.json', copy: 'Copy file', main: true,
        text: json({ mcpServers: { [c.server]: { url: c.mcp, headers: { Authorization: `Bearer ${c.key}` } } } }) },
      { kind: 'note', text: `If that file already has servers, add only the “${c.server}” part inside “mcpServers”.` },
    ],
    help: (c) => [
      ['Nothing shows up', 'Open Customize and turn the server on. The Output panel has a list called MCP Logs.'],
      ['The log shows 401', 'The key was removed, turned off or has ended. Make a new key and save the file again.'],
      ['Your other servers are gone', `The new file replaced them. Put them back beside “${esc(c.server)}” inside “mcpServers”.`],
    ],
  },
  // docs/cli.md
  terminal: {
    name: 'Terminal', from: 'your terminal', head: 'Paste this in your terminal',
    parts: (c) => [
      { kind: 'code', label: 'macOS or Linux', copy: 'Copy command', main: true,
        text: `printf '<h1>Hello</h1>\\n' > ${sampleFile} && ${CLI} publish ${sampleFile} --url ${c.base} --key ${c.key}` },
      { kind: 'note', text: `This writes ${sampleFile} in the folder you are in, publishes it and prints its link. It needs Node 22 or newer and Git.` },
      { kind: 'more', label: 'Install it for your own files', parts: [
        { kind: 'code', label: 'Install and sign in', copy: 'Copy commands',
          text: `npm install -g github:anvilnine/artifacts\nexport ARTIFACTS_URL=${c.base}\nexport ARTIFACTS_API_KEY=${c.key}\nartifacts list` },
        { kind: 'note', text: 'After this, publish any file with “artifacts publish” and its name.' },
      ] },
    ],
    help: () => [
      ['It says 401 Unauthorized', 'The key was removed, turned off or has ended. Make a new key and paste the new command.'],
      ['It says “fetch failed”', 'This computer cannot reach the address in the command. Open it in a browser there to check.'],
      ['The command does not start', 'It needs Node 22 or newer and Git. Check with <code>node --version</code> and <code>git --version</code>.'],
    ],
  },
  // docs/ci-preview.md and https://cli.github.com/manual/gh_secret_set
  ci: {
    name: 'CI', from: 'CI', head: 'Add this to GitHub Actions', reach: 'public',
    parts: (c) => [
      { kind: 'code', label: '1. Save the key as a secret, in your repository', copy: 'Copy command', main: true,
        text: `gh secret set DROPKILN_KEY --body ${c.key}` },
      { kind: 'code', label: '2. Save as .github/workflows/dropkiln.yml', copy: 'Copy file',
        text: `name: Publish\non: workflow_dispatch\njobs:\n  publish:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n      - run: ${CLI} publish README.md\n        env:\n          ARTIFACTS_URL: ${c.base}\n          ARTIFACTS_API_KEY: \${{ secrets.DROPKILN_KEY }}` },
      { kind: 'note', text: 'Commit the file, then run it from the Actions tab. It publishes README.md. The link is printed in the job log, so anyone who can read the log can open it.' },
    ],
    help: () => [
      ['It says “API key required”', 'The secret is missing. Its name must be DROPKILN_KEY.'],
      ['It says 401 Unauthorized', 'The secret holds a key that was removed or has ended. Save the new key again.'],
      ['It says “fetch failed”', 'The build machine cannot reach the address in the file. It has to be public.'],
    ],
  },
  other: {
    name: 'Other', from: 'your tool', then: 'Then ask your agent', head: 'Give your tool these',
    parts: (c) => [
      { kind: 'note', text: 'For any tool that speaks MCP over Streamable HTTP and can send a header.' },
      { kind: 'values', rows: [
        { label: 'URL', value: c.mcp },
        { label: 'Header name', value: 'Authorization' },
        { label: 'Header value', value: `Bearer ${c.key}`, main: true },
      ] },
      { kind: 'code', label: 'No MCP? One request publishes a page', copy: 'Copy command',
        text: `curl -X POST ${c.base}/api/artifacts -H "Authorization: Bearer ${c.key}" -H "Content-Type: application/json" -d '{"type":"html","content":"<h1>Hello</h1>"}'` },
    ],
    help: () => [
      ['It says 405', 'The tool is trying the older SSE transport. Choose Streamable HTTP.'],
      ['It says 401', 'Send the header as Authorization, with the word Bearer and a space before the key.'],
      ['It cannot delete a file', 'An “Add and change” key never deletes. Delete here, or make a key that may do everything.'],
    ],
  },
};

const SIGN_INS = {
  // https://code.claude.com/docs/en/mcp#authenticate-from-the-command-line
  'claude-code': {
    command: (c) => `claude mcp add --transport http --scope user ${c.server} ${c.mcp} && claude mcp login ${c.server}`,
    browser: () => 'Open the link printed in your terminal.',
  },
  // https://learn.chatgpt.com/docs/extend/mcp. `add` finds the sign-in and opens it by itself: a `login` after it
  // would ask the owner a second time.
  codex: {
    command: (c) => `codex mcp add ${c.server} --url ${c.mcp}`,
    browser: (c) => `Run <code>codex mcp login ${esc(c.server)} --no-browser</code> and open the link it prints. After you allow it, paste the full address your browser goes to back into the terminal.`,
  },
  // https://github.com/pingdotgg/t3code/blob/main/docs/user/tools.md
  t3: {
    browser: () => 'Go back to Settings, then Tools, and choose Sign in for this server.',
  },
  // https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp
  hermes: {
    command: (c) => `hermes mcp add ${c.server} --url ${c.mcp} --auth oauth`,
    browser: () => 'Open the link printed in your terminal.',
  },
};
// Hermes needs sign-in here. The key recipes in the command menu still use TOOLS.
const HERMES = { name: 'Hermes Agent', from: 'Hermes Agent' };
const canSignIn = () => S.cfg?.agentSignIn === true && !!SIGN_INS[CON.tool];

// ---------------------------------------------------------------------------------------------
// State. A new key lives here and nowhere else: it is gone on leaving this screen, signing out or
// reload, as the server only keeps a hash of it.
// ---------------------------------------------------------------------------------------------
const WAIT_EVERY = 3000;
const WAIT_SLOW = 6000;
const WAIT_FOR = 10 * 60 * 1000;
const WAIT_ROWS = 3;
const CON = {
  tool: TOOLS[store.get('dk-tool', '')] ? store.get('dk-tool') : 'claude-code',
  made: new Map(),      // tool id -> { key, id, name, createdAt }
  visit: 0,             // moves on each time the screen is left, so a late key is not shown
  keys: null, keysError: '', listSig: '',
  removing: new Set(),  // key ids on their way out, with an Undo still open
  wait: null,
  useSig: '', runSig: '', signInSig: '',
  byHand: false,        // the owner asked for the key steps where one command would do
  way: '',              // the owner's choice where the tool can sign in
  typed: false,         // the name field holds the owner's own words
  stepsOnPhone: false,
};
const curTool = () => CON.tool === 'hermes' ? HERMES : TOOLS[CON.tool];
const trySentence = () => 'Publish a page that says hello with ' + PRODUCT + '.';

const SCOPE_WORDS = {
  read: 'Can see your files, cannot change them',
  publish: 'Can add and change files, cannot delete them',
  full: 'Can do everything, deleting files included',
};
const keyWords = (k) => SCOPE_WORDS[['full', 'publish', 'read'].find((s) => (k.scopes || []).includes(s)) || 'read'];

// A name the list does not have yet.
function freeName(wanted) {
  const taken = new Set((CON.keys || []).map((k) => k.name.toLowerCase()));
  let name = wanted, n = 2;
  while (taken.has(name.toLowerCase())) name = wanted + ' ' + n++;
  return name;
}
const keyNameFor = () => freeName(CON.tool === 'other' ? 'My tool' : curTool().name);

// ---------------------------------------------------------------------------------------------
// Can the tool reach this server at all? A connector or a build machine comes from the internet.
// ---------------------------------------------------------------------------------------------
function unreachable(tool) {
  if (!tool.reach) return '';
  let url;
  try { url = new URL(S.baseUrl); } catch { return ''; }
  const h = url.hostname;
  const local = /^(localhost|.*\.localhost|.*\.local|0\.0\.0\.0|\[::1?\]|\[f[cd].*|127\..*|10\..*|192\.168\..*|169\.254\..*|172\.(1[6-9]|2\d|3[01])\..*)$/i.test(h) || !h.includes('.') && !h.startsWith('[');
  if (!local && (tool.reach === 'public' || (url.protocol === 'https:' && !url.port))) return '';
  const who = CON.tool === 'ci' ? 'A build machine' : tool.from;
  return `${who} cannot reach ${S.baseUrl}. It connects from the internet, so this needs a public ${tool.reach === 'https' ? 'https ' : ''}address.`
    + (S.cfg && S.cfg.hosted === false ? ' Set BASE_URL to that address.' : '');
}

// ---------------------------------------------------------------------------------------------
// One command instead of a key to copy: `artifacts connect` (docs/cli.md) sets up these tools.
// ---------------------------------------------------------------------------------------------
const CONNECTS = new Set(['claude-code', 'codex', 'opencode']);
const ON_WINDOWS = /^win/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');
// What `npm i -g` and `artifacts connect` accept: https, or plain http for this computer only.
function noCommandWhy() {
  if (!CONNECTS.has(CON.tool)) return '';
  if (ON_WINDOWS) return 'On Windows, connect by hand with these steps.';
  let url;
  try { url = new URL(S.baseUrl); } catch { return ''; }
  if (url.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)) return 'The one command needs an https address. These steps work without it.';
  return '';
}
// A server that takes nothing new refuses to connect, and says why in the key steps.
const commandFits = () => CONNECTS.has(CON.tool) && !noCommandWhy() && (S.limits.mode || 'active') === 'active';
const oneCommand = () => commandFits() && !CON.byHand;
function connectWay() {
  if (!canSignIn()) return oneCommand() ? 'command' : 'key';
  if (CON.way === 'key' || CON.way === 'sign-in') return CON.way;
  return commandFits() ? 'command' : 'sign-in';
}

// ---------------------------------------------------------------------------------------------
// Copy. The button answers in place; a clipboard that refuses leaves the text to copy by hand.
// ---------------------------------------------------------------------------------------------
function copyButton(label, text, { main, onCopy, aria } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn con-copy' + (main ? ' btn-blue' : ' sm');
  b.innerHTML = ic('copy') + '<span></span>';
  b.lastChild.textContent = label;
  if (aria) b.setAttribute('aria-label', aria);
  b.addEventListener('click', () => {
    // copyText() says "Copied" in the button, at the same width.
    copyText(text).then((ok) => {
      if (!ok) return copyByHand(text, label.replace(/^Copy ?/, '') || 'Text');
      announce('Copied.');
    });
    if (onCopy) onCopy();
  });
  return b;
}
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

// ---------------------------------------------------------------------------------------------
// Step 3: what to paste.
// ---------------------------------------------------------------------------------------------
function drawPart(part, tool, way = 'key') {
  const waits = () => startWait(tool, way);
  if (part.kind === 'note') {
    const p = el('p', 'con-note');
    if (part.html) p.innerHTML = part.html; else p.textContent = part.text;
    return p;
  }
  if (part.kind === 'code') {
    const box = el('div', 'con-block');
    const code = el('div', 'con-code');
    // An option such as --header must not break at its dashes when the line wraps.
    const pre = el('pre');
    pre.append(...part.text.split(/(--[a-z-]+)/).map((s, i) => (i % 2 ? el('span', 'con-opt', s) : s)));
    pre.tabIndex = 0;
    pre.setAttribute('aria-label', part.label);
    // Selected and copied by hand counts too.
    pre.addEventListener('copy', () => { if (!part.quiet) waits(); });
    code.append(el('p', 'con-code-h', part.label), pre);
    const acts = el('div', 'con-acts');
    acts.append(copyButton(part.copy, part.text, { main: part.main, onCopy: part.quiet ? null : waits }));
    box.append(code, acts);
    return box;
  }
  if (part.kind === 'values') {
    const list = el('dl', 'vals');
    for (const row of part.rows) {
      const line = el('div', 'val');
      const dd = el('dd');
      dd.append(el('code', '', row.value));
      line.append(el('dt', '', row.label), dd);
      if (row.copy !== false) {
        const act = el('dd', 'val-act');
        act.append(copyButton('Copy', row.value, { main: row.main, onCopy: waits, aria: 'Copy ' + row.label.toLowerCase() }));
        line.append(act);
      }
      list.append(line);
    }
    return list;
  }
  const more = el('details', 'con-more');
  const sum = el('summary');
  sum.innerHTML = ic('chev') + '<span></span>';
  sum.lastChild.textContent = part.label;
  more.append(sum, ...part.parts.map((p) => drawPart(p, tool, way)));
  return more;
}

function renderUse() {
  const tool = curTool();
  const made = CON.made.get(CON.tool);
  const problem = unreachable(tool);
  const again = !!CON.keys && CON.keys.some((k) => k.name.replace(/ \d+$/, '') === tool.name && (!made || k.id !== made.id));
  const sig = [CON.tool, made ? made.id : '', S.baseUrl, problem, again].join('|');
  if (sig === CON.useSig) return;
  CON.useSig = sig;

  const c = { base: S.baseUrl, mcp: S.baseUrl + '/mcp', server: mcpName(), key: made ? made.key : '', again };
  $('useTitle').textContent = tool.head;
  $('conHelpList').innerHTML = tool.help(c).map(([what, fix]) => `<div><dt>${what}</dt><dd>${fix}</dd></div>`).join('');
  const box = $('conUse');
  box.replaceChildren();
  if (problem) return box.append(el('p', 'con-none', problem));
  if (!made) return box.append(el('p', 'con-none', 'Make a key first. What to paste then appears here, with the key already in it.'));
  box.append(...tool.parts(c).filter(Boolean).map((p) => drawPart(p, tool)));
  if (tool.then) {
    const ask = el('div', 'con-try');
    const words = el('div');
    words.append(el('p', 'con-try-h', tool.then), el('p', 'con-try-s', trySentence()));
    ask.append(words, copyButton('Copy', trySentence(), { aria: 'Copy the sentence' }));
    box.append(ask);
  }
}

// The command, what happens next and what it needs. Search shows the same (palette.js).
function commandNodes(tool, signInOffered = false) {
  const block = drawPart({ kind: 'code', label: 'Terminal, on macOS or Linux', copy: 'Copy command', main: true,
    text: `npm i -g github:anvilnine/artifacts && artifacts connect ${new URL(S.baseUrl).origin}` }, tool, 'command');
  const next = el('ol', 'con-next');
  next.setAttribute('role', 'list'); // Safari drops the list without its bullets otherwise.
  next.append(el('li', '', 'A short code appears, and your browser opens.'), el('li', '', 'Check the code matches, then press “Allow publishing”.'));
  const last = el('li');
  const words = el('span', '', `Start a new ${tool.name} session and ask: `);
  words.append(el('b', '', trySentence()));
  last.append(words);
  if (!signInOffered) last.append(copyButton('Copy', trySentence(), { aria: 'Copy the sentence' }));
  next.append(last);
  const note = signInOffered
    ? 'Needs Node 22 or newer and Git. Your agent can also publish files from your computer.'
    : 'Needs Node 22 or newer and Git. You never see or copy a key.';
  return [block, next, el('p', 'con-note', note)];
}
function renderRun() {
  const tool = curTool();
  const address = new URL(S.baseUrl).origin;
  const offered = canSignIn();
  const sig = [CON.tool, address, offered].join('|');
  if (sig === CON.runSig) return;
  CON.runSig = sig;
  $('conRun').replaceChildren(...commandNodes(tool, offered));
  if (offered) $('runHelp').before($('runWays'));
  else $('runHelp').after($('runWays'));
  $('runHelpList').innerHTML = [
    ['npm says “permission denied”', 'It may not write its global folder. Install Node with a version manager, or connect by hand.'],
    ['The terminal says the code ran out', 'A code works for five minutes. Run the command again.'],
    ['It says the name “dropkiln” is taken', 'The tool already has another entry by that name. The terminal says how to free it.'],
    ['The terminal is on another computer, over SSH', 'Open the address it prints in any browser, then type the code.'],
    ['You want to undo it', `Run <code>artifacts disconnect ${esc(address)}</code> there.`],
  ].map(([what, fix]) => `<div><dt>${what}</dt><dd>${fix}</dd></div>`).join('');
}

function renderSignIn() {
  const tool = curTool();
  const recipe = SIGN_INS[CON.tool];
  const c = { mcp: S.baseUrl + '/mcp', server: mcpName() };
  const sig = [CON.tool, c.mcp, c.server].join('|');
  if (sig === CON.signInSig) return;
  CON.signInSig = sig;
  $('signInTitle').textContent = 'Sign in from ' + tool.name;
  const terminal = CON.tool === 'hermes'
    ? 'Nothing to install, no key. Run this in your terminal and choose the tools to enable when asked.'
    : 'Nothing to install, no key. Run this in your terminal.';
  const parts = recipe.command ? [
    { kind: 'note', text: terminal },
    { kind: 'code', label: 'Terminal', copy: 'Copy command', main: true, text: recipe.command(c) },
  ] : [
    { kind: 'note', text: 'Open Settings, then Tools, and add an HTTP MCP server. Leave the client secret blank.' },
    { kind: 'values', rows: [
      { label: 'Name', value: c.server, copy: false },
      { label: 'URL', value: c.mcp, main: true },
      { label: 'OAuth client ID', value: 't3-code', copy: false },
    ] },
    { kind: 'note', text: 'Save it, start a new thread, then choose Sign in when asked.' },
  ];
  parts.push({ kind: 'note', text: 'Your browser asks you to allow it. Then ask your agent to publish.' });
  $('conSignIn').replaceChildren(...parts.map((part) => drawPart(part, tool, 'sign-in')));
  $('signInHelpList').innerHTML = [
    ['It was refused', 'Start sign-in again. Allow it only if you just started it yourself.'],
    ['It asks you to sign in again after 90 days', 'Sign in again to keep publishing. It can also ask sooner if your tool went 30 days without renewing.'],
    ['Your browser did not open', recipe.browser(c)],
  ].map(([what, fix]) => `<div><dt>${what}</dt><dd>${fix}</dd></div>`).join('');
}

// ---------------------------------------------------------------------------------------------
// Waiting for the first page. Asks at most every 3 seconds, stops after 10 minutes, and asks
// nothing while the tab is hidden or another screen is open, so a sleeping server can sleep.
// ---------------------------------------------------------------------------------------------
const fileTime = (a) => Math.max(ts(a.createdAt), ts(a.updatedAt));
const usedKeys = () => CON.keys && new Map(CON.keys.map((k) => [k.id, k.lastUsedAt]));
function startWait(tool, way = 'key') {
  if (curTool() !== tool) return;
  const external = way !== 'key';
  const made = CON.made.get(CON.tool);
  if (!external && !made) return;
  const w = CON.wait;
  if (w && w.toolId === CON.tool && w.way === way && w.phase !== 'stopped' && (external || w.keyId === made.id)) return;
  if (w) clearTimeout(w.timer);
  // If the tool makes its own connection, watch for its row before looking for a new page.
  CON.wait = {
    toolId: CON.tool, way, keyId: external ? null : made.id, known: external ? usedKeys() : null, computer: '',
    since: external ? Math.max(0, ...S.items.map(fileTime)) + 1 : Date.parse(made.createdAt) || 0,
    until: Date.now() + WAIT_FOR, phase: 'waiting', file: null, failed: false, busy: false, last: Date.now(), timer: 0,
  };
  renderWait();
  nextCheck(CON.wait);
}
const waitOver = (w) => !w || w.phase === 'arrived' || w.phase === 'stopped';
const waitPaused = (w) => document.hidden || S.route.name !== 'connect' || document.body.dataset.state !== 'app'
  || (w.way === 'sign-in' && (w.toolId !== CON.tool || connectWay() !== 'sign-in' || $('conSteps').hidden));
function nextCheck(w) {
  clearTimeout(w.timer);
  if (CON.wait !== w || waitOver(w) || w.busy || waitPaused(w)) return;
  // After two minutes, half as often.
  const every = w.until - Date.now() > WAIT_FOR - 120000 ? WAIT_EVERY : WAIT_SLOW;
  w.timer = setTimeout(() => check(w), Math.max(0, w.last + every - Date.now()));
}
async function check(w) {
  if (CON.wait !== w || waitOver(w) || waitPaused(w)) return;
  if (Date.now() >= w.until) { w.phase = 'stopped'; return renderWait(); }
  w.busy = true;
  w.last = Date.now();
  try {
    const r = await api('GET', '/api/keys');
    if (CON.wait !== w) return;
    w.failed = !r.ok;
    if (r.ok) {
      takeKeys(r.data);
      if (w.way !== 'key' && !w.keyId) {
        if (!w.known) w.known = usedKeys();
        const key = w.way === 'sign-in'
          ? CON.keys.find((k) => k.signedInApp === (TOOLS[w.toolId] || HERMES).name && !k.disabled && !k.broken && !w.known.has(k.id))
          : CON.keys.find((k) => k.connectedFrom !== undefined && (!w.known.has(k.id) || k.lastUsedAt !== w.known.get(k.id)));
        if (key) Object.assign(w, { keyId: key.id, computer: key.connectedFrom, phase: 'connected' });
      } else {
        const key = CON.keys.find((k) => k.id === w.keyId);
        // Removed somewhere else: what was to be pasted no longer works.
        if (!key || (w.way === 'sign-in' && (key.disabled || key.broken))) {
          if (w.way !== 'sign-in') { CON.made.delete(w.toolId); dropWait(); return renderConnect(); }
          Object.assign(w, { keyId: null, phase: 'waiting', broken: null });
        } else if ((w.way === 'sign-in' || key.lastUsedAt) && w.phase === 'waiting') w.phase = 'connected';
      }
    }
    if (w.phase === 'connected' && !waitPaused(w)) {
      // The newest few are enough: the list comes newest updatedAt first, and every write sets
      // updatedAt at or after createdAt, unless the server clock steps back between the two. The
      // whole library, checked every few seconds, kept a slow line full for the whole wait.
      const list = await api('GET', '/api/artifacts?limit=' + WAIT_ROWS);
      if (CON.wait !== w) return;
      w.failed = !list.ok;
      const fresh = list.ok && Array.isArray(list.data) ? list.data.filter((a) => a && a.slug && fileTime(a) >= w.since).sort((a, b) => fileTime(b) - fileTime(a))[0] : null;
      // A page that cannot be shown yet is not "It works": the check goes on until one can.
      w.broken = fresh && fresh.shows === false ? fresh : null;
      if (fresh && !w.broken) { w.phase = 'arrived'; w.file = fresh; refresh(); }
      else if (w.broken) refresh();
    }
  } finally {
    w.busy = false;
  }
  renderWait();
  nextCheck(w);
}
function dropWait() {
  if (CON.wait) clearTimeout(CON.wait.timer);
  CON.wait = null;
  renderWait();
}
document.addEventListener('visibilitychange', () => {
  const w = CON.wait;
  if (!w) return;
  if (document.hidden) clearTimeout(w.timer); else nextCheck(w);
});

function renderWait() {
  const box = $('conWait');
  const way = connectWay();
  const cmd = way === 'command';
  const signIn = way === 'sign-in';
  const w = CON.wait && CON.wait.toolId === CON.tool && CON.wait.way === way ? CON.wait : null;
  const tool = curTool();
  // One line that lives in the step on screen.
  const home = cmd ? $('runWait') : signIn ? $('signInWait') : $('conUse');
  if (way !== 'key' && box.parentNode !== home) home.append(box);
  if (way === 'key' && box.previousElementSibling !== home) home.after(box);
  const blocked = !!w && !!publishBlock();
  const broken = !!w && w.phase === 'connected' && w.broken;
  const sig = w ? [w.phase, w.failed, w.keyId, w.way, blocked, broken && broken.slug + broken.updatedAt].join('|') : '';
  const arrived = !!w && w.phase === 'arrived';
  $('stepUse').classList.toggle('done', arrived);
  $('stepRun').classList.toggle('done', arrived);
  $('stepSignIn').classList.toggle('done', arrived && signIn);
  // One filled button on a screen: "Open it" takes it over from the copy button.
  if (arrived) qsa('.con-copy.btn-blue', $('conSteps')).forEach((n) => n.classList.remove('btn-blue'));
  if (box.dataset.sig === sig) {
    // Nothing new: the dot blinks once, so each check is seen.
    const dot = qs('.wait-dot', box);
    if (dot) { dot.classList.remove('on'); void dot.offsetWidth; dot.classList.add('on'); }
    return;
  }
  box.dataset.sig = sig;
  box.replaceChildren();
  if (!w || (signIn && w.phase === 'waiting' && !w.failed)) return;
  const row = el('div', 'wait ' + w.phase);
  const words = el('div', 'wait-words');
  row.append(w.phase === 'arrived' ? svgIcon('check') : el('span', 'wait-dot'), words);
  const say = (head, sub) => { words.append(el('p', 'wait-h', head)); if (sub) words.append(el('p', 'wait-s', sub)); };
  const sub = (usual) => (w.failed ? 'Cannot check right now. Trying again.' : blocked ? 'No page can arrive until uploads work again.' : usual);
  if (broken) {
    say('The page arrived, but it cannot be shown yet', broken.problem);
    words.append(el('p', 'wait-s', 'This line changes when a fixed version arrives.'));
    const link = el('a', 'btn', 'See its page');
    link.href = '#a/' + encodeURIComponent(broken.slug);
    const acts = el('div', 'con-acts');
    acts.append(link);
    words.append(acts);
  } else if (w.phase === 'waiting') say('Waiting for the first page from ' + tool.from, sub('This line changes by itself. Keep this page open.'));
  else if (w.phase === 'connected') say(w.cmd ? '“' + w.computer + '” is connected' : tool.from.replace(/^./, (ch) => ch.toUpperCase()) + ' is connected', sub(w.cmd ? 'Waiting for its first page. Ask ' + tool.from + ' for one.' : 'Waiting for its first page.'));
  else if (w.phase === 'stopped') {
    say('Stopped checking after 10 minutes', cmd ? 'Nothing is lost. Check again when you have run it.' : signIn ? 'You can still sign in and publish.' : 'Your key still works.');
    const b = el('button', 'btn sm', 'Check again');
    b.type = 'button';
    b.addEventListener('click', () => { Object.assign(w, { phase: 'waiting', until: Date.now() + WAIT_FOR, last: 0 }); renderWait(); nextCheck(w); });
    row.append(b);
  } else {
    const a = w.file;
    say('It works', '“' + labelOf(a) + '” arrived just now.');
    const b = el('button', 'btn btn-blue', 'Open');
    b.type = 'button';
    b.addEventListener('click', () => openFile(a));
    const link = el('a', 'btn btn-ghost', 'See its page');
    link.href = '#a/' + encodeURIComponent(a.slug);
    const acts = el('div', 'con-acts');
    acts.append(b, link);
    words.append(acts);
  }
  box.append(row);
  if (w.phase === 'arrived') row.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
function svgIcon(name) {
  const t = document.createElement('template');
  t.innerHTML = ic(name);
  return t.content.firstChild;
}

// ---------------------------------------------------------------------------------------------
// Step 2: the key.
// ---------------------------------------------------------------------------------------------
function bindKeyForm(form, { suggest, toolId, onMade }) {
  const name = qs('[data-name]', form);
  const day = qs('input[type=date]', form);
  const more = qs('.kend', form);
  const scope = () => qs('input[name=scope]:checked', form).value;
  const errorOf = (which, field, text) => {
    qs(`[data-err=${which}]`, form).textContent = text;
    if (field) field.setAttribute('aria-invalid', text ? 'true' : 'false');
  };
  const nameProblem = () => (name.value.trim() ? '' : 'Give the key a name, such as the tool that will use it.');
  const dayProblem = () => (day.validity.badInput ? 'That is not a whole date.' : day.value && day.value < isoDay(0) ? 'That date has passed. Pick a later one.' : '');
  const syncScope = () => { qs('[data-scope]', form).textContent = SCOPE_WORDS[scope()] + '.'; };
  const reset = () => {
    form.reset();
    name.value = suggest();
    day.min = isoDay(0);
    more.open = false;
    errorOf('name', name, '');
    errorOf('day', day, '');
    errorOf('form', null, '');
    syncScope();
  };
  form.addEventListener('change', syncScope);
  name.addEventListener('blur', () => errorOf('name', name, nameProblem()));
  name.addEventListener('input', () => { if (!nameProblem()) errorOf('name', name, ''); });
  day.addEventListener('blur', () => errorOf('day', day, dayProblem()));
  day.addEventListener('input', () => { if (!dayProblem()) errorOf('day', day, ''); });
  qs('.presets', form).addEventListener('click', (e) => {
    const b = e.target.closest('[data-d]');
    if (!b) return;
    day.value = +b.dataset.d ? isoDay(+b.dataset.d) : '';
    errorOf('day', day, '');
    if (!+b.dataset.d) more.open = false;
  });
  guardSubmit(form, async () => {
    errorOf('form', null, '');
    errorOf('name', name, nameProblem());
    errorOf('day', day, dayProblem());
    if (nameProblem()) return name.focus();
    if (dayProblem()) { more.open = true; return day.focus(); }
    const forTool = toolId();
    const visit = CON.visit;
    const r = await api('POST', '/api/keys', { name: name.value.trim(), scopes: [scope()], expiresAt: day.value ? endOfDay(day.value) : undefined });
    if (!r.ok || !r.data.key) return errorOf('form', null, r.status === 0 ? NO_CONNECTION : 'Could not make the key. ' + sentence(errText(r, 'The server did not answer')) + ' Try again.');
    onMade(r.data, forTool, visit);
  });
  return reset;
}

// The made key, in place of the form. The server never shows it again. On the page the key is
// inside what step 3 shows, so it is printed here only where nothing else holds it.
function madeBox(made, { again, done, show }) {
  const box = el('div', 'kmade');
  box.append(el('p', 'hint', show ? 'This key is shown only once. Copy it now.' : 'This key is shown only once, and it is in step 3. Copy it before you leave.'));
  if (show) {
    const chip = el('div', 'linkchip');
    chip.append(el('code', '', made.key));
    box.append(chip);
  }
  const b = el('button', 'btn btn-ghost sm', again.label);
  b.type = 'button';
  b.addEventListener('click', again.act);
  const acts = el('div', 'con-acts');
  acts.append(copyButton(show ? 'Copy key' : 'Copy key only', made.key, { onCopy: done }), b);
  box.append(acts);
  return box;
}

function renderStepKey() {
  // Paused, closed or full: a key can still be made, and publishes again when new files can.
  const blocked = publishBlock();
  $('conPaused').hidden = !blocked;
  $('conPaused').textContent = blocked ? blocked + ' A key works again once uploads do.' : '';
  const made = CON.made.get(CON.tool);
  const problem = unreachable(curTool());
  $('keyNeedless').hidden = !problem;
  $('keyNeedless').textContent = problem ? 'No key is needed until the address is public.' : '';
  $('keyForm').hidden = !!made || !!problem;
  $('stepKey').classList.toggle('done', !!made);
  $('keyTitle').textContent = made && !problem ? '“' + made.name + '” is ready' : 'Make a key';
  qs('[data-submit]', $('keyForm')).textContent = 'Make a key for ' + (CON.tool === 'other' ? 'your tool' : curTool().name);
  if (!CON.typed) $('keyName').value = keyNameFor();
  const box = $('keyReveal');
  const sig = made && !problem ? made.id : '';
  if (box.dataset.sig === sig && (box.childElementCount > 0) === !!sig) return;
  box.dataset.sig = sig;
  box.replaceChildren();
  if (!sig) return;
  box.append(madeBox(made, {
    done: () => startWait(curTool()),
    again: { label: 'Make another key', act: () => { CON.made.delete(CON.tool); if (CON.wait && CON.wait.toolId === CON.tool) dropWait(); resetConnectKey(); CON.typed = false; renderConnect(); $('keyName').focus(); } },
  }));
}

// The answer came after the person had gone: the key is not put on screen behind their back.
function tooLate(data, visit) {
  if (visit === CON.visit) return false;
  if (document.body.dataset.state === 'app') {
    toast('“' + data.name + '” was made after you left, so it was not shown. Remove it and make a new one if you need it.');
    loadKeys();
  }
  return true;
}
const resetConnectKey = bindKeyForm($('keyForm'), {
  suggest: keyNameFor,
  toolId: () => CON.tool,
  onMade: (data, toolId, visit) => {
    if (tooLate(data, visit)) return;
    CON.made.set(toolId, { key: data.key, id: data.id, name: data.name, createdAt: data.createdAt });
    if (CON.wait && CON.wait.toolId === toolId) dropWait();
    CON.typed = false;
    resetConnectKey();
    renderConnect();
    announce('Key made. What to paste is ready.');
    const next = qs('.con-copy.btn-blue', $('conUse'));
    if (next && CON.tool === toolId) next.focus({ preventScroll: true });
    loadKeys();
  },
});
$('keyName').addEventListener('input', () => { CON.typed = true; });

// ---------------------------------------------------------------------------------------------
// The keys there are.
// ---------------------------------------------------------------------------------------------
const WEEK = 7 * DAY;
function usedWords(v) {
  const t = ts(v);
  if (!t) return 'Never used';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'Used just now';
  if (m < 60) return 'Used ' + plural(m, 'minute') + ' ago';
  if (m < 1440) return 'Used ' + plural(Math.floor(m / 60), 'hour') + ' ago';
  if (m < 10080) return 'Used ' + plural(Math.floor(m / 1440), 'day') + ' ago';
  return 'Used on ' + fmtDate(t);
}
function endWords(v) {
  if (!v) return 'No end date';
  const left = Date.parse(v) - Date.now();
  if (left <= 0) return 'Ended ' + fmtDate(v);
  return left < 14 * DAY ? 'Ends in ' + timeLeft(v) : 'Ends ' + fmtDate(v, true);
}

const keyEnded = (k) => !!k.expiresAt && Date.parse(k.expiresAt) <= Date.now();
function takeKeys(data) {
  CON.keys = (Array.isArray(data) ? data : []).filter((k) => k && k.id);
  CON.keysError = '';
  // What was to be pasted no longer works with a key that is off or has ended.
  let dropped = false;
  for (const [tool, made] of CON.made) {
    const key = CON.keys.find((k) => k.id === made.id);
    if (key && (key.disabled || key.broken || keyEnded(key))) dropped = CON.made.delete(tool);
  }
  if (dropped && S.route.name === 'connect' && CON.tool !== 'hermes') { renderStepKey(); renderUse(); }
  renderKeys();
}
async function loadKeys() {
  CON.keysError = '';
  renderKeys();
  const r = await api('GET', '/api/keys');
  if (r.ok) takeKeys(r.data);
  else { CON.keysError = 'Could not load your keys. ' + errText(r); renderKeys(); }
  if (S.route.name === 'connect') renderConnect();
}

// Another key goes by the same name, so the name alone does not say which is meant.
const hasTwin = (k) => (CON.keys || []).some((other) => other.id !== k.id && other.name.toLowerCase() === k.name.toLowerCase());
const keyLabel = (k) => '“' + k.name + '”' + (hasTwin(k) && k.prefix ? ' (' + k.prefix + '…)' : '');
function keyRow(k) {
  const ended = keyEnded(k);
  const tag = k.broken ? '<span class="badge bad">Broken</span>' : ended ? '<span class="badge bad">Ended</span>' : k.disabled ? '<span class="badge">Turned off</span>' : '';
  const meta = [k.connectedFrom !== undefined ? 'Made by artifacts connect' : '', usedWords(k.lastUsedAt), endWords(k.expiresAt), k.prefix ? k.prefix + '…' : '', k.redirects ? 'made ' + plural(k.redirects, 'short link') : ''].filter(Boolean);
  const who = esc(k.name);
  const which = esc(hasTwin(k) && k.prefix ? k.name + ', starting ' + k.prefix : k.name);
  return `<li data-id="${esc(k.id)}" class="${k.disabled || k.broken || ended ? 'off' : ''}">
    <p class="kname"><b>${who}</b>${tag}</p>
    <p class="kmay">${esc(k.broken ? 'It cannot be used. Remove it and make a new one.' : keyWords(k) + '.')}</p>
    <p class="kmeta">${meta.map((m) => `<span>${esc(m)}</span>`).join('')}</p>
    <p class="kacts">${k.broken || ended ? '' : `<button class="btn btn-ghost sm" type="button" data-ktoggle aria-label="${k.disabled ? 'Turn on' : 'Turn off'} ${which}">${k.disabled ? 'Turn on' : 'Turn off'}</button>`}<button class="btn btn-ghost sm kremove" type="button" data-kremove aria-label="Remove ${which}">Remove</button></p>
  </li>`;
}
function renderKeys() {
  const box = $('keyList');
  const shown = (CON.keys || []).filter((k) => !CON.removing.has(k.id));
  $('keyCount').textContent = shown.length ? plural(shown.length, 'key') : '';
  $('keyListErr').textContent = CON.keysError;
  let html;
  if (CON.keysError && !shown.length) html = '<button class="btn sm" type="button" data-kretry>Try again</button>';
  else if (CON.keys === null) html = '<p class="hint">Loading your keys…</p><div class="kskel" aria-hidden="true"></div>';
  else if (!shown.length) html = `<div class="con-none"><p><b>No keys yet</b></p><p>${keySays()}</p><button class="btn sm" type="button" data-kfirst>${ic('key')}Make a key</button></div>`;
  else html = '<ul class="klist">' + shown.map(keyRow).join('') + '</ul>';
  // Left alone when nothing changed, so focus and a pressed button survive a check.
  if (html === CON.listSig) return;
  const focused = box.contains(document.activeElement) && document.activeElement.closest('li[data-id]');
  const label = focused && document.activeElement.getAttribute('aria-label');
  CON.listSig = html;
  box.innerHTML = html;
  if (label) qsa('button', box).find((b) => b.getAttribute('aria-label') === label)?.focus({ preventScroll: true });
}

async function removeKey(key) {
  const url = '/api/keys/' + encodeURIComponent(key.id);
  const gone = () => {
    for (const [tool, made] of CON.made) if (made.id === key.id) CON.made.delete(tool);
    if (CON.wait && CON.wait.keyId === key.id) dropWait();
    renderConnect();
  };
  const twin = hasTwin(key);
  const label = keyLabel(key);
  // Used this week, or one of two with the same name: ask first, and say which one this is.
  if (twin || (!key.broken && Date.now() - ts(key.lastUsedAt) < WEEK)) {
    const which = key.prefix ? 'This key starts ' + key.prefix + '…' + (ts(key.createdAt) ? ' and was made ' + fmtDate(ts(key.createdAt)) : '') + '. ' : '';
    const ok = await confirmDlg('Remove “' + key.name + '”?', which + usedWords(key.lastUsedAt) + '. Whatever uses it stops publishing at once.', 'Remove key', true);
    if (!ok) return;
    const r = await api('DELETE', url);
    if (!r.ok) return toast(errText(r, 'Could not remove the key'), { error: true });
    CON.keys = CON.keys.filter((k) => k.id !== key.id);
    gone();
    renderKeys();
    $('keysTitle').focus();
    return toast(label + ' is removed.');
  }
  // Otherwise it is turned off now and deleted when the Undo has gone, so nothing can use it meanwhile.
  CON.removing.add(key.id);
  renderKeys();
  const r = await api('PATCH', url, { disabled: true });
  if (!r.ok) {
    CON.removing.delete(key.id);
    renderKeys();
    return toast(errText(r, 'Could not remove the key'), { error: true });
  }
  gone();
  toast(label + ' is removed.', {
    action: async () => {
      const back = await api('PATCH', url, { disabled: key.disabled });
      CON.removing.delete(key.id);
      if (!back.ok) toast(errText(back, 'Could not bring the key back. It is turned off'), { error: true });
      loadKeys();
    },
    onLapse: async () => {
      const del = await api('DELETE', url);
      CON.removing.delete(key.id);
      if (!del.ok && del.status !== 404) toast(errText(del, 'Could not delete the key. It is turned off'), { error: true });
      loadKeys();
    },
  });
}

$('keyList').addEventListener('click', async (e) => {
  if (e.target.closest('[data-kretry]')) return loadKeys();
  if (e.target.closest('[data-kfirst]')) {
    CON.stepsOnPhone = true;
    if (canSignIn() && CON.tool !== 'hermes') CON.way = 'key';
    renderConnect();
    const target = $('keyForm').hidden ? $('toolTitle') : $('keyName');
    target.scrollIntoView({ block: 'center' });
    return target.focus();
  }
  const row = e.target.closest('li[data-id]');
  const key = row && CON.keys.find((k) => k.id === row.dataset.id);
  if (!key) return;
  if (e.target.closest('[data-kremove]')) return removeKey(key);
  const t = e.target.closest('[data-ktoggle]');
  if (!t) return;
  const done = busy(t, key.disabled ? 'Turning on…' : 'Turning off…');
  const r = await api('PATCH', '/api/keys/' + encodeURIComponent(key.id), { disabled: !key.disabled });
  if (!r.ok) {
    done();
    CON.listSig = '';
    renderKeys();
    return toast(errText(r, 'Could not change the key'), { error: true });
  }
  toast(key.disabled ? '“' + key.name + '” works again.' : '“' + key.name + '” is off. Turn it on to use it again.');
  loadKeys();
});

// ---------------------------------------------------------------------------------------------
// The screen. Called on every visit and after every refresh, so it must not undo what is typed.
// ---------------------------------------------------------------------------------------------
const onPhone = matchMedia('(pointer: coarse) and (max-width: 719px)');
function renderConnect() {
  if (!renderConnect.loaded) {
    renderConnect.loaded = true;
    // A new sign-in: nothing from the last one stays.
    CON.made.clear();
    CON.removing.clear();
    Object.assign(CON, { keys: null, listSig: '', useSig: '', runSig: '', signInSig: '', byHand: false, way: '', typed: false });
    dropWait();
    resetConnectKey();
    loadKeys();
  }
  const enabled = S.cfg?.agentSignIn === true;
  $('conHermes').hidden = !enabled;
  if (enabled && store.get('dk-tool', '') === 'hermes') CON.tool = 'hermes';
  else if (!enabled && CON.tool === 'hermes') CON.tool = 'claude-code';
  qs(`input[name=conTool][value="${CON.tool}"]`).checked = true;
  const away = onPhone.matches && !CON.stepsOnPhone;
  $('conPhone').hidden = !away;
  $('conSteps').hidden = away;
  const way = connectWay();
  const cmd = way === 'command', signIn = way === 'sign-in';
  const offered = canSignIn(), fits = commandFits();
  const why = noCommandWhy();
  $('conWhy').hidden = !why || signIn;
  $('conWhy').textContent = why;
  $('stepRun').hidden = !cmd;
  $('stepSignIn').hidden = !signIn;
  $('stepKey').hidden = $('stepUse').hidden = way !== 'key';
  $('conSignInFromRun').hidden = $('conSignInFromKey').hidden = !offered;
  $('conRunFromKey').hidden = $('conRunFromSignIn').hidden = !fits;
  $('signInWays').hidden = CON.tool === 'hermes';
  $('conOneCommand').hidden = way !== 'key' || !(fits || offered);
  $('conByHand').textContent = offered ? 'Use a key by hand' : 'Do it by hand';
  if (cmd) renderRun();
  if (signIn) {
    renderSignIn();
    // A person can type the steps as well as copy them.
    if (!away && S.route.name === 'connect' && S.loaded && CON.keys
      && (CON.wait?.way !== way || CON.wait.toolId !== CON.tool)) startWait(curTool(), way);
  }
  if (CON.tool !== 'hermes') {
    renderStepKey();
    renderUse();
  }
  renderWait();
  if (CON.wait) nextCheck(CON.wait);
}
$('conTools').addEventListener('change', (e) => {
  CON.tool = e.target.value;
  store.set('dk-tool', CON.tool);
  CON.typed = false;
  CON.way = '';
  renderConnect();
});
// The button that was pressed goes away with its step, so the focus moves to what took its place.
$('conSteps').addEventListener('click', (e) => {
  const choice = e.target.closest('[data-con-way]');
  if (!choice) return;
  const way = choice.dataset.conWay;
  if (canSignIn()) CON.way = way;
  else CON.byHand = way === 'key';
  renderConnect();
  $({ command: 'runTitle', 'sign-in': 'signInTitle', key: 'keyTitle' }[way]).focus();
});
onPhone.addEventListener('change', () => { if (S.route.name === 'connect') renderConnect(); });

// Leaving the screen, signing out or leaving the page: a key that was shown is gone, from the
// screen, from any field it was copied into, and from memory.
function forgetShownKeys() {
  CON.visit += 1;
  const secrets = [...CON.made.values()].map((made) => made.key);
  CON.made.clear();
  CON.useSig = '';
  $('conUse').replaceChildren();
  $('keyReveal').replaceChildren();
  delete $('keyReveal').dataset.sig;
  $('commandReveal').replaceChildren();
  for (const field of qsa('dialog input, dialog textarea')) {
    if (secrets.some((key) => field.value.includes(key))) field.value = '';
  }
}
let onConnect = false;
function watchLeaving() {
  const here = !$('vConnect').hidden && document.body.dataset.state === 'app';
  if (onConnect && !here) forgetShownKeys();
  onConnect = here;
}
new MutationObserver(watchLeaving).observe($('vConnect'), { attributes: true, attributeFilter: ['hidden'] });
watchLeaving(); // this file can arrive with Connect already on screen
new MutationObserver(() => {
  if (document.body.dataset.state === 'app') return watchLeaving();
  // Signed out: a key made from search on any other screen goes too.
  forgetShownKeys();
  onConnect = false;
}).observe(document.body, { attributes: true, attributeFilter: ['data-state'] });
addEventListener('pagehide', forgetShownKeys);
// Back can bring the page out of the browser's cache.
addEventListener('pageshow', (e) => { if (e.persisted && S.route.name === 'connect') renderConnect(); });
// The room used is counted after the screen is drawn.
new MutationObserver(() => { if (S.route.name === 'connect') renderConnect(); }).observe(document.body, { attributes: true, attributeFilter: ['data-nopublish'] });
$('conShow').addEventListener('click', () => { CON.stepsOnPhone = true; renderConnect(); $('toolTitle').focus(); });
$('conSend').addEventListener('click', () => {
  const url = location.origin + '/#connect';
  const copy = () => copyText(url).then((ok) => (ok ? toast('Address copied. Open it on your computer.') : copyByHand(url, 'Address')));
  if (!navigator.share) return copy();
  navigator.share({ title: 'Connect to ' + PRODUCT, url }).catch((err) => { if (err.name !== 'AbortError') copy(); });
});
for (const id of ['toolTitle', 'keysTitle', 'keyTitle', 'runTitle']) $(id).tabIndex = -1;

// ---------------------------------------------------------------------------------------------
// "New key" in search, in its own dialog.
// ---------------------------------------------------------------------------------------------
const quickKeyForm = $('keyForm').cloneNode(true);
quickKeyForm.id = 'quickKeyForm';
qsa('[id]', quickKeyForm).forEach((n) => { n.id = 'quick-' + n.id; });
qsa('label[for]', quickKeyForm).forEach((n) => { n.htmlFor = 'quick-' + n.htmlFor; });
qsa('[aria-describedby]', quickKeyForm).forEach((n) => n.setAttribute('aria-describedby', 'quick-' + n.getAttribute('aria-describedby')));
qs('[data-submit]', quickKeyForm).textContent = 'Make key';
$('commandReveal').before(quickKeyForm);
const resetQuickKey = bindKeyForm(quickKeyForm, {
  suggest: () => freeName('My key'),
  toolId: () => null,
  onMade: (data, toolId, visit) => {
    loadKeys();
    if (!$('dCommands').open || visit !== CON.visit) return;
    $('commandBack').hidden = quickKeyForm.hidden = true;
    const box = madeBox(data, { show: true, again: { label: 'Done', act: () => { $('commandReveal').replaceChildren(); $('dCommands').close(); } } });
    qs('.btn-ghost', box).dataset.kdone = '';
    $('commandReveal').replaceChildren(box);
    qs('.con-copy', box).focus();
  },
});

function openCommandKey() {
  $('commandSearch').hidden = true;
  $('commandKey').hidden = false;
  $('commandBack').hidden = quickKeyForm.hidden = false;
  $('commandReveal').replaceChildren();
  $('dCommands').setAttribute('aria-label', 'New key');
  resetQuickKey();
  qs('.kend', quickKeyForm).open = true;
  qs('[data-name]', quickKeyForm).select();
}
$('commandBack').onclick = backToCommands;
$('dCommands').addEventListener('cancel', (e) => {
  if (quickKeyForm.dataset.busy) e.preventDefault();
  else if (!$('commandKey').hidden && !quickKeyForm.hidden) {
    e.preventDefault();
    backToCommands();
  }
});
$('dCommands').addEventListener('click', (e) => {
  if (e.target === $('dCommands') && (quickKeyForm.dataset.busy || quickKeyForm.hidden)) e.stopPropagation();
  if (quickKeyForm.dataset.busy && e.target.closest('button')) e.stopPropagation();
}, true);
$('dCommands').addEventListener('closed', () => {
  $('commandReveal').replaceChildren();
  $('commandList').replaceChildren();
  $('commandQuery').value = '';
  $('commandQuery').removeAttribute('aria-activedescendant');
  $('commandQuery').oninput = $('commandQuery').onkeydown = null;
});
