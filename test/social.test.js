// Link-preview metadata: what the two parsers accept and refuse, and what the tag renderer
// puts in a head. Both halves are pure, so nothing here needs a running instance.
//
// The tag renderer is the half worth testing here rather than over HTTP: an assertion on a
// served page has to fish one line out of a whole document, and the escaping cases below would
// each need their own publish.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chatPicture,
  parseDescription,
  parseOgImage,
  previewReach,
  socialTags,
} from '../lib/social.js';

const CANONICAL = 'https://artifacts.example.com/a/ci-social';

test('a description collapses whitespace and survives the round trip', () => {
  assert.equal(parseDescription('  what   this page is  '), 'what this page is');
  assert.equal(parseDescription('two\nlines'), 'two lines');
  assert.equal(parseDescription(''), '');
  assert.equal(parseDescription(null), '');
});

test('an og image must be an absolute http(s) URL and normalizes', () => {
  assert.equal(parseOgImage('https://EXAMPLE.com/a.png'), 'https://example.com/a.png');
  assert.equal(parseOgImage('http://example.com'), 'http://example.com/');
  assert.equal(parseOgImage('  https://example.com/b.png  '), 'https://example.com/b.png');
  assert.equal(parseOgImage(''), '');
  assert.equal(parseOgImage(null), '');
  for (const bad of [
    '/preview.png',
    '//example.com/preview.png',
    'preview.png',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'file:///etc/passwd',
    'not a url',
  ]) {
    assert.throws(() => parseOgImage(bad), { status: 400 }, `accepted ${bad}`);
  }
});

test('an og image cannot carry credentials, the way a redirect target cannot', () => {
  assert.throws(() => parseOgImage('https://alice:s3cret@example.com/a.png'), { status: 400 });
  assert.throws(() => parseOgImage('https://alice@example.com/a.png'), { status: 400 });
});

test('the tags name the canonical url and fall back to the slug for a title', () => {
  const tags = socialTags({ slug: 'ci-social' }, CANONICAL);
  assert.match(tags, /<meta property="og:title" content="ci-social">/);
  assert.match(tags, new RegExp(`<meta property="og:url" content="${CANONICAL}">`));
  assert.match(tags, /<meta property="og:type" content="website">/);
  // No description set, so neither description tag is written at all.
  assert.doesNotMatch(tags, /name="description"/);
  assert.doesNotMatch(tags, /og:description/);
  assert.doesNotMatch(tags, /og:image/);
});

test('a title, a description and an image cannot break out of the attribute', () => {
  const tags = socialTags(
    {
      slug: 'ci-social',
      title: '"><script>alert(1)</script>',
      description: 'ends with " and <b>markup</b>',
      ogImage: 'https://example.com/a.png?q="><script>x</script>',
    },
    'https://artifacts.example.com/a/ci-social?"><script>y</script>',
  );
  assert.doesNotMatch(tags, /<script>/);
  assert.doesNotMatch(tags, /<b>/);
  // Every quote inside a value is entity-escaped, so each line is still one whole tag with two
  // attributes and nothing hanging off the end.
  for (const line of tags.split('\n')) {
    assert.match(line, /^<meta (name|property)="[a-z:_]+" content="[^"<>]*">$/, `broke out: ${line}`);
  }
});

// --- branding in the share-link tags ---
// The 404, password and md pages are what a person sees; these tags are what Slack, Discord and
// X see, and they were the one viewer-facing surface with no branding hook at all.

test('the brand logo is the preview image only when the artifact sets none', () => {
  const brand = { siteName: '', image: 'https://cdn.example.com/logo.png' };
  const fallback = socialTags({ slug: 'ci-social' }, CANONICAL, brand);
  assert.match(fallback, /<meta property="og:image" content="https:\/\/cdn\.example\.com\/logo\.png">/);
  assert.match(fallback, /twitter:card" content="summary_large_image"/);

  const own = socialTags({ slug: 'ci-social', ogImage: 'https://example.com/own.png' }, CANONICAL, brand);
  assert.match(own, /content="https:\/\/example\.com\/own\.png"/);
  assert.doesNotMatch(own, /logo\.png/);
});

test('a site name is escaped on the way into the tag', () => {
  const tags = socialTags({ slug: 'ci-social' }, CANONICAL, { siteName: 'A & "B"', image: '' });
  assert.match(tags, /content="A &amp; &quot;B&quot;">/);
});

// ---------------------------------------------------------------------------
// Where a link preview actually shows
// ---------------------------------------------------------------------------
//
// The API, the CLI, the MCP tools and the dashboard all accept description and ogImage for any
// type, and the list reports them as set. That is only half true: the tags go into a head the
// server builds, and for an html, jsx, tsx or zip artifact the server builds no head unless the
// frame is on. Stored bytes go out untouched. Rather than splicing tags into someone's document,
// every surface that sets a preview says plainly when it will not show.

test('md, pdf and bpmn carry a preview with or without the frame', () => {
  for (const type of ['md', 'pdf', 'bpmn']) {
    for (const framed of [true, false]) {
      const reach = previewReach({ type, framed });
      assert.equal(reach.shows, true, `${type} framed=${framed}`);
      assert.equal(reach.why, '');
    }
  }
});

test('an html, jsx, tsx or zip artifact carries a preview only while framed', () => {
  for (const type of ['html', 'jsx', 'tsx', 'zip']) {
    assert.equal(previewReach({ type, framed: true }).shows, true, `${type} framed`);
    const off = previewReach({ type, framed: false });
    assert.equal(off.shows, false, `${type} unframed`);
    assert.match(off.why, /frame is off/);
  }
});

test('a redirect never carries a preview, framed or not', () => {
  for (const framed of [true, false]) {
    const reach = previewReach({ type: 'redirect', framed });
    assert.equal(reach.shows, false);
    assert.match(reach.why, /301/);
  }
});


// A public picture stands for itself in a chat. Anything else keeps the preview it had.
test('only a public, live picture shows itself where its link is pasted', () => {
  const picture = { slug: 'poster', type: 'image', title: 'Poster', image: { kind: 'jpg', bytes: 90_000, width: 800, height: 600 } };
  const copy = { type: 'image/jpeg', size: 40_000, source: 'auto', width: 960, height: 720, updatedAt: '2026-12-26T00:00:00.000Z' };
  const heavy = { ...picture, image: { ...picture.image, bytes: 4_000_000, width: 4000, height: 3000 } };
  const shown = (meta) => {
    const found = chatPicture(meta);
    return found && [found.path.split('?')[0], found.width, found.height];
  };
  const page = '/a/poster/file.jpg';

  assert.deepEqual(shown(picture), [page, 800, 600]);
  assert.deepEqual(shown({ ...picture, image: { ...picture.image, turned: true } }), [page, 600, 800]);
  assert.deepEqual(shown({ ...heavy, preview: copy }), ['/a/poster/card.jpg', 960, 720]);
  // Too heavy and no copy, or only one that will not do: nothing.
  assert.equal(shown(heavy), null);
  assert.equal(shown({ ...heavy, preview: { ...copy, source: 'upload' } }), null);
  assert.equal(shown({ ...heavy, preview: { ...copy, width: 1600 } }), null);
  assert.equal(shown({ ...heavy, preview: { ...copy, size: 400_000 } }), null);
  assert.equal(shown({ ...heavy, preview: { ...copy, stale: true } }), null);
  assert.equal(shown({ ...picture, image: { ...picture.image, width: 3000, height: 3000 } }), null);
  for (const closed of [
    { visibility: 'private' }, { visibility: 'password' }, { disabled: true }, { pinned: true },
    { expiresAt: '2000-01-01T00:00:00.000Z' }, { trashedAt: '2026-12-01T00:00:00.000Z' },
  ]) assert.equal(shown({ ...picture, preview: copy, ...closed }), null, JSON.stringify(closed));

  const tags = socialTags(picture, CANONICAL, undefined, { ...chatPicture(picture), url: 'https://artifacts.example.com/a/poster/file.jpg' });
  assert.match(tags, /og:image" content="[^"]*\/file\.jpg"/);
  assert.match(tags, /og:image:alt" content="Poster"/);
  // The address the owner chose wins, and nothing about the picture is said beside it.
  const owners = socialTags({ ...picture, ogImage: 'https://example.com/card.png' }, CANONICAL, undefined, { url: 'https://artifacts.example.com/x', width: 1 });
  assert.match(owners, /og:image" content="https:\/\/example\.com\/card\.png"/);
  assert.doesNotMatch(owners, /og:image:/);
});
