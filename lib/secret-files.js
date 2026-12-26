// What looks like a secret, by its name or by what it holds. The bridge's path tools and
// `artifacts deploy` share it. Every pattern here is bounded: a file made for it must not be able to
// hold the process.
import { imageKind } from './image.js';
import { SITE_NAMES } from './site-files.js';

const ENV_NAME = /^\.env(\.|$)|\.env$/;
const KEY_NAME = /^id_(rsa|dsa|ecdsa|ed25519)|\.(pem|key|p8|p12|pfx|jks|keystore|ppk)$/;
const OTHER_NAME = /^(key|local)\.properties$|\.tfstate(\.|$)/;
// A data file with such a name holds credentials. A page or a script with it is about them.
const DATA_TYPES = new Set(['', 'json', 'yaml', 'yml', 'toml', 'ini', 'txt', 'env', 'properties', 'xml', 'csv', 'tsv', 'tfvars']);
// Whole words of a name, also when it writes two of them apart: "api-keys", "apiKeys" and "api_key".
// `secretary.json` and `passwordless.json` are ordinary files.
const WORDS = new Set(['credential', 'cred', 'secret', 'password', 'passwd', 'login', 'apikey', 'accesskey', 'privatekey', 'sshkey', 'recoverycode', 'backupcode',
  'seedphrase', 'cookie', 'storagestate', 'tfvar', 'rootkey', 'wallet', 'vault', 'bitwarden', 'keystore', 'accesstoken', 'refreshtoken', 'authtoken',
  'oauthclient', 'serviceaccount', 'appsetting', 'localsetting', 'firebaseadminsdk']);
// Only as the whole name: `tokens.json` is an ordinary file of a design system.
const WHOLE_NAMES = /^(token|auth|env|key|mcp|kubeconfig|claude_desktop_config)$/;
const single = (word) => word.replace(/([^s])s$/, '$1');
// Folders whose files hold the words of pages, such as `en/auth.json`.
const TRANSLATIONS = new Set(['locales', 'locale', 'i18n', 'lang', 'langs', 'translations', 'messages']);

export const isEnvOrKeyName = (name) => ENV_NAME.test(name.toLowerCase()) || KEY_NAME.test(name.toLowerCase());

function credentialName(name) {
  const dot = name.lastIndexOf('.');
  if (!DATA_TYPES.has(dot > 0 ? name.slice(dot + 1).toLowerCase() : '')) return false;
  const stem = dot > 0 ? name.slice(0, dot) : name;
  if (WHOLE_NAMES.test(stem.toLowerCase())) return true;
  const words = stem.slice(0, 200).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[-_. ]+/).filter(Boolean);
  if (words.at(-1) === 'token' && words.at(-2) !== 'design') return true;
  const plain = words.map(single);
  return plain.some((word, at) => [1, 2, 3].some((n) => WORDS.has(plain.slice(at, at + n).join(''))));
}

// Why a name is not published, or null. `parents` are the folders above it inside what is published.
// `beside` says whether a file of a name lies in the same folder.
export function leftOutReason(name, isDir, { parents = [], beside = () => false } = {}) {
  const lower = name.toLowerCase();
  const above = parents.map((part) => part.toLowerCase());
  if (isDir) {
    // Expo puts the icon fonts of a web build in assets/node_modules.
    if (lower === 'node_modules') return above.includes('assets') ? null : 'installed packages';
    if (lower === 'secrets') return 'a folder of secrets';
    return lower.startsWith('.') && lower !== '.well-known' ? 'a hidden folder' : null;
  }
  if (ENV_NAME.test(lower)) return 'an env file';
  if (KEY_NAME.test(lower)) return 'a key or certificate file';
  // Words of a page about passwords or cookies. A static Next.js export writes login.txt beside login.html,
  // and the data of its pages below _next/data.
  const ofAPage = above.some((part, at) => TRANSLATIONS.has(part) || (part === '_next' && above[at + 1] === 'data'))
    || (lower.endsWith('.txt') && beside(lower.replace(/txt$/, 'html')));
  if (OTHER_NAME.test(lower) || (!ofAPage && credentialName(name))) return 'a credential file';
  return lower.startsWith('.') && !SITE_NAMES.has(name) ? 'a hidden file' : null;
}

// Token forms that never belong on a website. Each: a text that must be there, then the whole form with
// nothing of the same kind before or after it, or random text would hold one by chance.
const TOKENS = [
  ['ah_', /ah_[0-9a-f]{48}(?![0-9a-f])/g, 'a Dropkiln API key'],
  ...['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'].map((mark) => [mark, new RegExp(`(?<![A-Za-z0-9_-])${mark}[A-Za-z0-9]{36}(?![A-Za-z0-9_-])`, 'g'), 'a GitHub token']),
  ['github_pat_', /(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{20}/g, 'a GitHub token'],
  ['AKIA', /(?<![A-Za-z0-9+/])AKIA[0-9A-Z]{16}(?![A-Za-z0-9+/])/g, 'an AWS access key'],
  ...['xoxb-', 'xoxp-'].map((mark) => [mark, new RegExp(`(?<![A-Za-z0-9_-])${mark}[0-9]{8,16}-[A-Za-z0-9-]{16}`, 'g'), 'a Slack token']),
  ...['sk_live_', 'rk_live_'].map((mark) => [mark, new RegExp(`(?<![A-Za-z0-9_-])${mark}[A-Za-z0-9]{16}`, 'g'), 'a Stripe key']),
  ['AGE-SECRET-KEY-1', /AGE-SECRET-KEY-1[0-9A-Z]{40}/g, 'a private key'],
];
const openEnded = (form) => new RegExp(form.source.replace(/\(\?!\[[^\]]*\]\)$/, ''), form.flags);
// A guide writes AKIAIOSFODNN7EXAMPLE or a row of x. A real key has many different characters.
const madeUp = (value) => value.endsWith('EXAMPLE') || new Set(value).size < 8;
function holdsToken(text, form, mark) {
  for (const [value] of text.matchAll(form)) if (!madeUp(value.slice(mark.length))) return true;
  return false;
}

// Two looks, one after the other: one pattern over both would be slow on a file made for it.
function puttyKey(text) {
  const at = text.search(/PuTTY-User-Key-File-\d: /);
  return at >= 0 && /Private-Lines: \d/.test(text.slice(at));
}

const PEM_HEAD = /-----BEGIN (?:[A-Z0-9 ]{1,40} )?PRIVATE KEY(?: BLOCK)?-----|---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----/g;
// Where a file has more headers than this, nobody looks at each of them: it counts as a key.
const MOST_HEADS = 200;
// "-----BEGIN " in base64.
const PEM_BASE64 = 'LS0tLS1CRUdJTi';

// A key is rarely pasted as it was written: it is quoted, joined from strings or wrapped in tags.
// So what surrounds its lines is taken out of the text after a header, and then its characters are
// looked for. Code after a header has brackets or semicolons before it has a long run.
function pemKey(text) {
  let heads = 0;
  for (const head of text.matchAll(PEM_HEAD)) {
    if (++heads > MOST_HEADS) return true;
    const start = head.index + head[0].length;
    const after = text.slice(start, start + 400);
    const end = after.indexOf('----');
    const cleaned = (end < 0 ? after : after.slice(0, end))
      .replace(/<[^<>]*>/g, '')
      .replace(/\\+[rnt]?/g, '\n')
      .replace(/&[#a-z0-9]{1,8};/gi, '')
      .replace(/["'`,+>|]/g, '')
      .replace(/^[ \t]*(?:Version|Comment|Proc-Type|DEK-Info|Charset|MessageID|Hash|Subject):.*$/gm, '');
    if ((cleaned.split(/[(){};]/, 1)[0].match(/[A-Za-z0-9/=]{40,}/g) ?? []).some((run) => !madeUp(run))) return true;
  }
  return false;
}

function base64Key(text) {
  let found = 0;
  for (let at = text.indexOf(PEM_BASE64); at >= 0; at = text.indexOf(PEM_BASE64, at + 1)) {
    if (++found > MOST_HEADS) return true;
    if (Buffer.from(text.slice(at, at + 120), 'base64').toString('latin1').includes('PRIVATE KEY')) return true;
  }
  return false;
}

// Every second byte of ordinary text is zero in UTF-16.
function looksUtf16(bytes) {
  const head = bytes.subarray(0, 512);
  let zeros = 0;
  for (const byte of head) if (byte === 0) zeros++;
  return head.length > 1 && zeros > head.length * 0.3;
}

// What secret a file holds, or null.
export function secretInside(bytes) {
  // In a picture any byte can follow the text it holds, a letter too, and zeros say nothing about UTF-16.
  const picture = imageKind(bytes) !== null;
  const data = !picture && looksUtf16(bytes) ? Buffer.from(bytes.toString('latin1').replaceAll('\0', ''), 'latin1') : bytes;
  let text;
  const read = () => (text ??= data.toString('latin1'));
  for (const [marker, form, what] of TOKENS) if (data.includes(marker) && holdsToken(read(), picture ? openEnded(form) : form, marker)) return what;
  if (data.includes('PRIVATE KEY') && pemKey(read())) return 'a private key';
  if (data.includes('PuTTY-User-Key-File-') && puttyKey(read())) return 'a private key';
  if (data.includes(PEM_BASE64) && base64Key(read())) return 'a private key';
  return null;
}
