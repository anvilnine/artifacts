// What is said about a link must be true of that link. The functions are read out of the page's own scripts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (file) => readFile(new URL('../' + file, import.meta.url), 'utf8');
const [file, start, changes, answer] = await Promise.all(['public/dashboard/file.js', 'public/dashboard/start.js', 'public/dashboard/changes.js', 'shells/pin-feedback.html'].map(read));
const cut = (source, pattern) => pattern.exec(source)[0];
const fn = (source, name) => cut(source, new RegExp(`function ${name}\\([^]*?\\n\\}\\n`));

// Each link has its own end, and no sentence under both gives one date for the two.
test('each link says its own end', () => {
  const day = (d) => Date.UTC(2027, 0, d, 12);
  const longDate = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const words = new Function('keyExpiry', 'linkEnd', 'longDate', 'canAsk', [
    cut(file, /const LIVE_SAYS = .*\n/), fn(file, 'liveSays'), cut(file, /const reviewSays = .*\n/), fn(start, 'whoLine'),
    'return { liveSays, reviewSays, whoLine };',
  ].join(''))((url) => (url ? day(25) : null), () => day(30), longDate, () => true);
  const a = { visibility: 'private' };
  assert.match(words.liveSays(a, 'https://x.test/a/menu?k=1'), /Works until January 25, 2027\.$/);
  assert.match(words.reviewSays(day(2)), /until January 2, 2027\.$/);
  // A file that ends first takes its link with it.
  assert.match(words.liveSays({ ...a, expiresAt: new Date(day(20)).toISOString() }, 'https://x.test/a/menu?k=1'), /January 20, 2027/);
  assert.doesNotMatch(words.whoLine(a, 'https://x.test/a/menu?k=1'), /\d/);
});

test('a link that takes answers and a copy that does not are named apart', () => {
  const noun = new Function(`${fn(changes, 'copiesNoun')}; return copiesNoun;`)();
  const review = { feedback: true }, copy = { feedback: false };
  assert.equal(noun([review]), 'review link');
  assert.equal(noun([copy, copy]), 'saved copies');
  assert.equal(noun([review, copy]), 'review links and saved copies');
});

test('a refused picture says what to do, another refused file says what works', () => {
  const refusal = new Function('TYPE_BY_EXT', 'offers', 'extOf', 'formatsText', `${fn(start, 'refusal')}; return refusal;`)(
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
