// What is said about a link must be true of that link. The functions are read out of the page's own scripts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { KILN_CSS, KILN_SVG } from '../lib/page-style.js';

const read = (file) => readFile(new URL('../' + file, import.meta.url), 'utf8');
const [file, start, changes, answer, notice, base, publish] = await Promise.all(['public/dashboard/file.js', 'public/dashboard/start.js', 'public/dashboard/changes.js', 'shells/pin-feedback.html', 'shells/pin-notice.html', 'public/dashboard/base.js', 'public/dashboard/publish.js'].map(read));
const cut = (source, pattern) => pattern.exec(source)[0];
const fn = (source, name) => cut(source, new RegExp(`function ${name}\\([^]*?\\n\\}\\n`));

const DAY = 864e5;

// Each link has its own end, and no sentence under both gives one date for the two.
test('each link says its own end', () => {
  const day = (d) => Date.UTC(2027, 0, d, 12);
  const linkDay = (at) => 'the ' + new Date(at).getUTCDate() + 'th';
  const words = new Function('keyExpiry', 'linkEnd', 'linkDay', 'canAsk', [
    cut(file, /const LIVE_SAYS = .*\n/), fn(file, 'liveEnd'), fn(file, 'liveSays'), cut(file, /const reviewSays = .*\n/), fn(start, 'whoLine'),
    'return { liveSays, reviewSays, whoLine };',
  ].join(''))((url) => (url ? day(25) : null), () => day(30), linkDay, () => true);
  const a = { visibility: 'private' };
  assert.match(words.liveSays(a, 'https://x.test/a/menu?k=1'), /until the 25th\.$/);
  assert.match(words.reviewSays(day(8)), /until the 8th\.$/);
  // A file that ends first takes its link with it.
  assert.match(words.liveSays({ ...a, expiresAt: new Date(day(20)).toISOString() }, 'https://x.test/a/menu?k=1'), /the 20th/);
  assert.doesNotMatch(words.whoLine(a, 'https://x.test/a/menu?k=1'), /\d/);
});

test('a date far ahead has its year, a near one does not', () => {
  const linkDay = new Function('DAY', `${cut(base, /const longDate = [^]*?const linkDay = .*\n/)}; return linkDay;`)(DAY);
  assert.doesNotMatch(linkDay(Date.now() + 299 * DAY), /\d{4}/);
  assert.match(linkDay(Date.now() + 301 * DAY), /\d{4}/);
});

test('several files say once what they share, and a row only what differs', () => {
  const severalSays = new Function(`${fn(file, 'severalSays')}; return severalSays;`)();
  const row = { who: 'W', two: true, live: '25th', review: '2nd' };
  const alike = severalSays([row, row]);
  assert.deepEqual(alike.each, ['', '']);
  assert.deepEqual(alike.all.filter((line) => /25th|2nd|^W$/.test(line)).length, 3);
  const unlike = severalSays([row, { ...row, who: 'V', live: '20th' }]);
  assert.ok(!unlike.all.join(' ').match(/25th|20th|W|V/));
  assert.match(unlike.each[0], /^W .*25th/);
  assert.match(unlike.each[1], /^V .*20th/);
});

test('a link that ends early in the reader’s day says the hour', () => {
  const answerBy = new Function(`${cut(notice, /const answerBy = [^]*?\n  \};\n/)}; return answerBy;`)();
  assert.match(answerBy(new Date(2027, 0, 2, 8, 53)), /8:53/);
  assert.doesNotMatch(answerBy(new Date(2027, 0, 2, 23, 59)), /:/);
});

test('the owner hears of the email only where one is sent', () => {
  const says = (cfg) => new Function('S', `${cut(file, /const hearsSays = .*\n/)}; return hearsSays();`)({ cfg });
  assert.match(says({ hosted: true, events: true }), /email/i);
  assert.doesNotMatch(says({ hosted: true }), /email/i);
  assert.equal(says({ events: true }), '');
});

test('the answers name their file, safely, and mention a signature once', () => {
  const stubs = {
    FILE: { notes: [{ id: '1', decision: 'looks-good' }, { id: '2', decision: 'looks-good' }], unseen: new Set() }, S: { limits: {} },
    current: () => ({ title: '<menu>' }), titleOf: (a) => a.title, esc: (s) => String(s).replace(/</g, '&lt;'), linkShut: () => false,
    currentRevision: () => '', fmtFull: () => 'then', timeHtml: () => '', ic: () => '', roundOf: () => '', DECISIONS: { 'looks-good': 'Looks good' },
  };
  const html = new Function(...Object.keys(stubs), `${fn(file, 'notesHtml')}; return notesHtml();`)(...Object.values(stubs));
  assert.match(html, /Answers<\/h2>\s*<p[^>]*>&lt;menu>/);
  assert.equal(html.match(/signature/g).length, 1);
});

test('only a yes puts the tick on the sheet that goes into the fire', () => {
  const line = cut(answer, /sent\.classList\.toggle\('yes'.*\n/);
  const ticked = (decision) => {
    let on;
    new Function('sent', 'mine', line)({ classList: { toggle: (name, value) => { on = value; } } }, { decision });
    return on;
  };
  assert.deepEqual([ticked('looks-good'), ticked('needs-changes')], [true, false]);
  assert.match(KILN_SVG, /class="dk-tick"/);
  assert.match(KILN_CSS, /\.yes \.dk-tick/);
});

test('a link that takes answers and a copy that does not are named apart', () => {
  const noun = new Function(`${fn(changes, 'copiesNoun')}; return copiesNoun;`)();
  const review = { feedback: true }, copy = { feedback: false };
  assert.equal(noun([review]), 'review link');
  assert.equal(noun([copy, copy]), 'saved copies');
  assert.equal(noun([review, copy]), 'review links and saved copies');
});

test('a refused picture says what to do, another refused file says what works', () => {
  const refusal = new Function('TYPE_BY_EXT', 'offers', 'extOf', 'formatsText', `${fn(publish, 'pictureRefusal')}; ${fn(start, 'refusal')}; return refusal;`)(
    {}, (type) => type === 'pdf', (name) => name.split('.').pop(), () => 'PDF');
  assert.match(refusal({ name: 'menu.svg' }), /Save it as a PDF/);
  assert.doesNotMatch(refusal({ name: 'menu.docx' }), /picture/);
});

test('the words asked for follow the choice, and go back when it is taken off', () => {
  const noteLabel = {};
  const choose = new Function('choices', 'noteLabel', `${cut(answer, /const ASKS = [^]*?\n  \};\n/)}; return choose;`)([], noteLabel);
  const asked = ['looks-good', 'needs-changes', ''].map((value) => (choose(value), noteLabel.textContent));
  assert.equal(new Set(asked).size, 3);
});
