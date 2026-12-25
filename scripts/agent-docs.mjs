// Writes llms.txt, openapi.json and robots.txt as a server with these settings answers them, for
// something that answers them in the server's place while it sleeps. It reads the same environment
// variables, starts no server and opens no storage.
//
//   BASE_URL=https://desk.example.org node scripts/agent-docs.mjs <folder>
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { agentDocsOn, agentPages, describedServer, robotsTxt } from '../lib/agent-docs.js';
import { createLimits } from '../lib/limits.js';

try {
  const [folder, ...more] = process.argv.slice(2);
  if (!folder || more.length) throw new Error('usage: node scripts/agent-docs.mjs <folder>');
  // The address is written as it is given, so that a caller can find it and put another in its place.
  const baseUrl = (process.env.BASE_URL || '').replace(/\/$/, '');
  if (!/^https?:/.test(baseUrl) || !URL.canParse(baseUrl) || new URL(baseUrl).origin !== baseUrl) {
    throw new Error('Set BASE_URL to the address the files are for: scheme, host and port only, in lower case, such as https://desk.example.org');
  }
  // Building the limits reads the settings and nothing else.
  const limits = createLimits({ env: process.env, storage: null, listMetas: null });
  const on = agentDocsOn(process.env);
  const pages = agentPages(describedServer({ env: process.env, limits, baseUrl }));
  await mkdir(folder, { recursive: true });
  for (const [name, text] of Object.entries(pages)) {
    if (on) await writeFile(path.join(folder, name), text);
    else await rm(path.join(folder, name), { force: true });
  }
  await writeFile(path.join(folder, 'robots.txt'), robotsTxt(on));
  console.log(on ? `Wrote llms.txt, openapi.json and robots.txt to ${folder}` : `AGENT_DOCS is off, so a server has robots.txt only. Wrote it to ${folder}`);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
