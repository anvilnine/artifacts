// The MCP clients that may ask a person to sign in. They are written down here, so this server never
// fetches a document from an address a stranger sent, and nobody can register a client from outside.
//
// Three of them name themselves with the address of a public document (a Client ID Metadata
// Document). The entries are copies of those documents, read on 26 December 2026. A client without a
// document has an ID that a person types into it.
//
// Every one of them gets its answer on the person's own computer. So a link that a stranger made cannot
// send a code to the stranger by itself. A person can still copy the address with the code in it out of
// the browser and send it, and the page warns about that.

const LOOPBACK = ['localhost', '127.0.0.1'];

const CLIENTS = [
  { id: 'https://claude.ai/oauth/claude-code-client-metadata', name: 'Claude Code', hosts: LOOPBACK },
  { id: 'https://chatgpt.com/oauth/codex/client.json', name: 'Codex', hosts: LOOPBACK },
  { id: 'https://hermesagent.com/oauth/client-metadata.json', name: 'Hermes Agent', hosts: LOOPBACK, ports: ['27890', '27891', '27892', '27893', '27894'] },
  { id: 't3-code', name: 'T3 Code', hosts: ['127.0.0.1'] },
];

export const clientNames = CLIENTS.map((client) => client.name);
export const findClient = (id) => CLIENTS.find((client) => client.id === id) ?? null;

// A client opens a free port for each sign-in, so its document names none and any port counts (RFC
// 8252, 7.3). Everything else has to match to the letter: the address is built again and compared.
export function returnsHome(client, address) {
  if (typeof address !== 'string' || !URL.canParse(address)) return false;
  const { hostname, port } = new URL(address);
  if (!client.hosts.includes(hostname)) return false;
  if (client.ports && !client.ports.includes(port)) return false;
  return address === `http://${hostname}${port && `:${port}`}/callback`;
}
