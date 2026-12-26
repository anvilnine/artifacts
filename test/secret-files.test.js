// What counts as a secret, by name and by content. Every value here is made up.
import assert from 'node:assert/strict';
import test from 'node:test';

import { leftOutReason, secretInside } from '../lib/secret-files.js';
import { png, pngChunk } from './helpers/pictures.js';

const BODY = 'b3BlbnNzaC1rZXktdjEA'.repeat(3);
// In pieces, so that no scan of this repository takes a made-up key for a real one.
const PRIVATE = ['PRIVATE', 'KEY'].join(' ');
const BEGIN = `-----BEGIN OPENSSH ${PRIVATE}-----`;
const END = `-----END OPENSSH ${PRIVATE}-----`;
const PEM = `${BEGIN}\n${BODY}\n${END}\n`;

test('common names of secret data files are noticed, and design tokens are not', () => {
  const secret = ['token.json', 'access_token.txt', 'api_keys.json', 'apikey.txt', 'oauth-client.json', 'mcp.json', 'claude_desktop_config.json',
    'rootkey.csv', 'admin_accessKeys.csv', 'gcp-credentials.json', 'my-credentials.json', 'terraform.tfvars.json', 'appsettings.Production.json',
    'local.settings.json', 'passwords.csv', 'passwords.txt', 'bitwarden_export_2026.json', 'recovery-codes.txt', 'cookies.json', 'cookies.txt',
    'storageState.json', 'private-key.json', 'private_key.txt', 'github-token.txt', 'creds.json', 'logins.csv', 'apiKeys.json', 'key.json', 'keystore.json', 'wallet.json', 'vault.json', 'secrets.prod.json',
    'prod.secrets.json', 'secrets.json.txt', 'env.json', 'auth.json'];
  assert.deepEqual(secret.filter((name) => !leftOutReason(name, false)), []);
  const ordinary = ['tokens.json', 'design-tokens.json', 'tokenizer.json', 'password-reset.html', 'secrets.md', 'auth.js', 'service-account-guide.html',
    'secretary.json', 'passwordless.json', 'vaulted-ceilings.json', 'design-token.json', 'access.json', 'keyboard.csv'];
  assert.deepEqual(ordinary.filter((name) => leftOutReason(name, false)), []);
  // What a page is about, and not a secret: translations, and the text and data of a Next.js export.
  assert.equal(leftOutReason('passwords.json', false, { parents: ['locales', 'en'] }), null);
  assert.equal(leftOutReason('forgot-password.json', false, { parents: ['_next', 'data', 'B'] }), null);
  assert.equal(leftOutReason('token.txt', false, { beside: (name) => name === 'token.html' }), null);
});

test('a key is noticed however it was pasted, and prose or code about keys is not one', () => {
  const lines = [BEGIN, BODY, END];
  const forms = {
    quote: lines.map((line) => `> ${line}`).join('\n'),
    joined: lines.map((line) => `  "${line}\\n" +`).join('\n'),
    array: `const key = [\n${lines.map((line) => `  '${line}',`).join('\n')}\n];`,
    jsonInJson: JSON.stringify(JSON.stringify({ key: PEM })),
    breaks: lines.join('<br>'),
    spans: lines.map((line) => `<span class="line" style="color: red;">${line}</span>`).join('\n'),
    utf16: Buffer.from(`\ufeff${PEM}`, 'utf16le'),
    base64: `client-key-data: ${Buffer.from(PEM).toString('base64')}`,
    putty: `PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\nPublic-Lines: 1\n${BODY}\nPrivate-Lines: 1\n${BODY}\n`,
    age: `AGE-SECRET-KEY-1${'QPZRY9X8GF'.repeat(5)}`,
    ssh2: `---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----\nComment: "rsa-key (made up)"\n${BODY}\n---- END SSH2 ENCRYPTED PRIVATE KEY ----`,
    dropkiln: `x_ah_${'0f1e2d3c4b5a'.repeat(4)}`,
    github: `token: ghp_${'A1b2C3d4E5f6'.repeat(3)}`,
    githubApp: `ghs_${'A1b2C3d4E5f6'.repeat(3)}`,
    githubFine: `github_pat_${'a1B2c3D4e5F'.repeat(2)}_${'b'.repeat(59)}`,
    aws: `key = AKIA${'QWERTY1234ASDF56'}`,
    slack: `xoxb-1234567890-${'abcdEFGH'.repeat(3)}`,
    stripe: `sk_live_${'x1Y2z3W4'.repeat(3)}`,
  };
  assert.deepEqual(Object.entries(forms).filter(([, text]) => !secretInside(Buffer.from(text))).map(([name]) => name), []);
  const harmless = [
    `The line ${BEGIN} starts a key file, and ${END} ends it.`,
    `var head="${BEGIN}",tail="${END}";function wrap(body){return head+"\\n"+body.match(/.{1,64}/g).join("\\n")+"\\n"+tail}`,
    `if(a.indexOf("-----BEGIN ${PRIVATE}-----")>=0){return decodeThePrivateKeyFromItsTextForm(a,options,callback)}`,
    `AIza${'SyMadeUpBrowserKeyThatMayBePublic12'}`,
    // The examples that public guides use.
    'aws_access_key_id = AKIAIOSFODNN7EXAMPLE',
    `ghp_${'x'.repeat(36)}`,
    `${BEGIN}\n${'x'.repeat(64)}\n${END}`,
    `random${'Zz9'.repeat(5)}ghp_${'A1b2C3d4E5f6'.repeat(3)}Zz9`,
  ];
  assert.deepEqual(harmless.filter((text) => secretInside(Buffer.from(text))), []);
});

test('no file can hold the process', () => {
  const made = [
    `a:-----BEGIN ${PRIVATE}-----\n`.repeat(100_000),
    `-----BEGIN ${PRIVATE}-----${'<'.repeat(400)}`.repeat(190),
    `-----BEGIN ${PRIVATE}-----\n${'a:'.repeat(200)}\n`.repeat(190),
    'PuTTY-User-Key-File-2: \n'.repeat(100_000),
    'ghp_'.repeat(700_000),
    'xoxb-12345678'.repeat(200_000),
    `ah_${'0'.repeat(3_000_000)}g`,
    'AKIA'.repeat(700_000),
  ];
  const started = performance.now();
  for (const text of made) secretInside(Buffer.from(text));
  assert.ok(performance.now() - started < 20_000);
});

test('a token in the text of a picture is noticed, whatever byte comes after it', () => {
  const token = `ghp_${'A1b2C3d4E5f6'.repeat(3)}`;
  for (const next of ['a', '-', '\0']) {
    assert.equal(secretInside(png({ extra: [pngChunk('tEXt', Buffer.from(`Comment\0${token}`)).subarray(0, -4), Buffer.from(`${next}abc`)] })), 'a GitHub token');
  }
  assert.equal(secretInside(png()), null);
});
