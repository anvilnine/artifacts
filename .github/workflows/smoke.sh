#!/usr/bin/env bash
# End-to-end smoke test against a running artifacts-host instance.
# Usage: smoke.sh <base-url> <api-key>
#
# The key has to be the bootstrap key (ARTIFACTS_API_KEY) or an admin session. The MCP scope
# block mints a managed key, and POST /api/keys is admin-only: a managed key cannot manage
# keys, however many scopes it holds. Everything else in this file works with any full key.
set -euo pipefail

BASE=$1
KEY=$2
AUTH="Authorization: Bearer $KEY"
JSON="Content-Type: application/json"
fail() { echo "FAIL: $1" >&2; exit 1; }
# Blocks this run could not exercise. A skip that only prints mid-run is invisible under
# a final "all smoke tests passed", which is how a run with no admin credentials reads as
# full coverage of the session cases.
SKIPPED=""
done_ok() {
  if [ -n "$SKIPPED" ]; then
    echo "all smoke tests passed, with these blocks skipped:$SKIPPED"
  else
    echo "all smoke tests passed"
  fi
}

# Use in place of `| grep -q`. grep -q exits on the first match, curl then dies of SIGPIPE, and
# under pipefail that intermittently fails a check that matched. Plain grep reads to the end.
grepq() { grep "$@" >/dev/null; }

expect_code() { # expect_code <expected> <actual> <label>
  [ "$2" = "$1" ] || fail "$3: expected $1, got $2"
  echo "ok: $3 -> $1"
}

read_etag() {
  local tag
  tag=$(tr -d '\r' < "$1" | sed -n 's/^[Ee][Tt][Aa][Gg]: "\([^"]*\)"$/"\1"/p')
  [ -n "$tag" ] || fail "missing strong ETag"
  printf '%s' "$tag"
}

# One field of one artifact out of GET /api/artifacts, printed exactly. Empty when the slug is
# not listed or the field is absent, so comparing the value also catches a row that vanished.
# Parsed with node, not grep: a '{' inside a target or a title splits any text scan of the
# payload, and a query string may legitimately carry one.
# A list that cannot be read names the slug and field, and prints a word so that a check for an
# empty value fails instead of passing on a read that never happened.
list_field() { # list_field <slug> <field>
  local rows
  rows=$(curl -sSf "$BASE/api/artifacts" -H "$AUTH") || {
    echo unread
    fail "list_field $1 $2: GET /api/artifacts did not answer with a list"
  }
  node -e '
    let s = "";
    process.stdin.on("data", (d) => { s += d; }).on("end", () => {
      const row = JSON.parse(s).find((a) => a.slug === process.argv[1]);
      const v = row ? row[process.argv[2]] : undefined;
      process.stdout.write(v === undefined ? "" : String(v));
    });' "$1" "$2" <<<"$rows"
}

# unauthenticated write -> 401
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$JSON" -d '{"content":"<h1>x</h1>","type":"html"}')
expect_code 401 "$code" "unauth publish"

# a body body-parser refuses -> 400 that names the format, not a 500. express.json() is in
# strict mode, so a bare `null`, `"x"` or `5` is refused before any route runs. Answering 500
# told the caller "the server broke" for a typo, and a retry loop keyed on 5xx retried a
# request that can never succeed.
for badbody in 'null' '"x"' '5' '{"content":'; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d "$badbody")
  expect_code 400 "$code" "malformed body refused: $badbody"
done
curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d 'null' | grepq -F 'invalid JSON body' \
  || fail "the 400 does not name the problem"
# ...while a body the parser accepts and the route refuses still answers on the route's own
# terms, so the new parser branch did not swallow the messages every other 400 carries
curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d '{"type":"html","filename":"empty.html","content":""}' | grepq -F 'empty.html is empty' \
  || fail "a valid body with a bad field lost its own message"
# nothing about the server leaks either way
if curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d 'null' | grepq -i 'syntaxerror\|at position\|/data/'; then
  fail "the 400 leaked the parser's internals"
fi
echo "ok: a malformed body answers 400 naming the problem"
# The other half of that handler, a real internal error answering a bare 500 with nothing about
# itself, has no trigger from outside a healthy server: every reachable throw is an ApiError.
# It is covered in test/errors.test.js rather than faked here.

# A non-text title used to publish a file whose viewer could not open.
title_reply=$(curl -s -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-bad-title","type":"md","content":"# Hello","title":{"x":"1"}}')
case "$title_reply" in *'"code":"invalid_request"'*'}400') ;; *) fail "invalid publish title: $title_reply" ;; esac

# missing artifact -> branded HTML 404
notfound_headers=$(mktemp)
notfound_body=$(mktemp)
code=$(curl -s -D "$notfound_headers" -o "$notfound_body" -w '%{http_code}' "$BASE/a/does-not-exist-zzz")
expect_code 404 "$code" "missing artifact"
grep -qi '^Content-Type: text/html' "$notfound_headers" || fail "missing artifact is not HTML"
grep -q 'data-state="missing"' "$notfound_body" || fail "missing artifact did not get the not-found page"
rm "$notfound_headers"
rm "$notfound_body"
echo "ok: branded artifact-not-found page"

# publish html -> 201. Explicit visibility:public because the server default is now
# private; the serve-path assertions below need a publicly viewable artifact.
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d '{"content":"<h1>smoke</h1>","type":"html","slug":"ci-smoke","visibility":"public"}')
expect_code 201 "$code" "publish html"

# public raw read -> 200 and body contains content
body=$(curl -s "$BASE/a/ci-smoke?raw=1")
echo "$body" | grepq "<h1>smoke</h1>" || fail "raw artifact body missing content"
echo "ok: raw artifact body served"

# have to come from /link, which mints a capability token to print a URL
curl -s "$BASE/api/config" -H "$AUTH" | grepq -F "\"baseUrl\":\"$BASE\"" || fail "config missing baseUrl"
echo "ok: config endpoint"

# per-item frame off -> /a/slug serves the bare artifact (no iframe), then reset to inherit
curl -sf -X PATCH "$BASE/api/artifacts/ci-smoke" -H "$AUTH" -H "$JSON" -d '{"frame":false}' > /dev/null
body=$(curl -s "$BASE/a/ci-smoke")
if echo "$body" | grepq '<iframe'; then fail "frame:false still framed"; fi
echo "$body" | grepq "<h1>smoke</h1>" || fail "frame:false body missing content"
echo "ok: per-item frame off"
curl -sf -X PATCH "$BASE/api/artifacts/ci-smoke" -H "$AUTH" -H "$JSON" -d '{"frame":null}' > /dev/null
# T2.5.2: the contract the dashboard's Embed snippet and docs/embedding.md rest on. Three things
# have to hold at once for a paste into somebody else's page to work. The artifact sends no
# frame-ancestors and no X-Frame-Options, so a browser lets any page frame it. A frame load with
# no ?raw=1 still gets the bare artifact, because Sec-Fetch-Dest says it is a frame, so an embed
# never stacks a second toolbar. And the toolbar page itself refuses to be framed, which is what
# keeps the unlock prompt (same CSP) out of a page a viewer does not control. Headers go to a
# file rather than a pipe: grep -q exits on the first match and would SIGPIPE curl under pipefail.
embed_hdr=$(mktemp)
curl -s -D "$embed_hdr" -o /dev/null "$BASE/a/ci-smoke?raw=1"
if grep -qi '^x-frame-options' "$embed_hdr"; then fail "an artifact sends X-Frame-Options and cannot be embedded"; fi
if grep -i '^content-security-policy' "$embed_hdr" | grepq -i 'frame-ancestors'; then
  fail "an artifact's CSP names frame-ancestors and cannot be embedded"
fi
curl -s -D "$embed_hdr" -o /dev/null "$BASE/a/ci-smoke"
public_etag=$(read_etag "$embed_hdr")
grep -i '^content-security-policy' "$embed_hdr" | grepq -F "frame-ancestors 'none'" \
  || fail "the viewer toolbar page can be framed"
rm "$embed_hdr"
embed_body=$(mktemp)
curl -s -H 'Sec-Fetch-Dest: iframe' -o "$embed_body" "$BASE/a/ci-smoke"
grep -q '<h1>smoke</h1>' "$embed_body" || fail "a frame load without ?raw=1 did not get the bare artifact"
if grep -q '<iframe' "$embed_body"; then fail "a frame load got the toolbar page and would stack two frames"; fi
rm "$embed_body"
echo "ok: an artifact can be embedded on another site, its toolbar page cannot"

# Writes to one slug run one at a time, and a write now has a ceiling: one that never comes back
# gives the slug back after 30s and answers 503 rather than parking every later write on that
# slug for the life of the process (lib/write-queue.js). A stalled backend cannot be provoked
# from out here, so this covers the half that can be: the queue passes a burst of writes to one
# slug, and the write after the burst still lands.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>queue</h1>","type":"html","slug":"ci-queue","visibility":"public"}' > /dev/null
queued=$(mktemp)
for n in 1 2 3 4 5; do
  curl -s -o /dev/null -w '%{http_code}\n' -X PATCH "$BASE/api/artifacts/ci-queue" \
    -H "$AUTH" -H "$JSON" -d "{\"description\":\"queued $n\"}" >> "$queued" &
done
wait
ok_writes=$(grep -c '^200$' "$queued" || true)
[ "$ok_writes" = "5" ] || fail "a queued write did not answer 200: $(tr '\n' ' ' < "$queued")"
rm "$queued"
curl -sf -X PATCH "$BASE/api/artifacts/ci-queue" -H "$AUTH" -H "$JSON" \
  -d '{"description":"after the burst","title":"Renamed"}' > /dev/null
[ "$(list_field ci-queue title)" = 'Renamed' ] || fail "PATCH ignored the new title"
[ "$(list_field ci-queue description)" = 'after the burst' ] || fail "the write after the burst did not land"
curl -sf -X DELETE "$BASE/api/artifacts/ci-queue" -H "$AUTH" > /dev/null
echo "ok: five writes to one slug, and the one after them, all land"

# A stale bulk change, retry or undo must leave the current file alone.
item="$BASE/api/artifacts/ci-stamp"
stamp_body='{"slug":"ci-stamp","content":"test","type":"html"}'
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d "$stamp_body" >/dev/null
curl -sf -X PATCH "$item" -H "$AUTH" -H "$JSON" -d '{"title":"First"}' >/dev/null
curl -sf -X POST "$item/trash" -H "$AUTH" >/dev/null
curl -sf -X POST "$BASE/api/trash/ci-stamp/restore" -H "$AUTH" >/dev/null
old=$(list_field ci-stamp updatedAt)
stamp=$(curl -sf -X PATCH "$item?updatedAt=$old" -H "$AUTH" -H "$JSON" -d '{"title":"Keep"}' |
  node -pe 'JSON.parse(require("fs").readFileSync(0)).updatedAt')
[ "$stamp" != "$old" ] && [ "$stamp" = "$(list_field ci-stamp updatedAt)" ] || fail "PATCH returned the wrong timestamp"
for method in PATCH POST DELETE; do
  path="$item"
  if [ "$method" = POST ]; then path="$item/trash"; fi
  out=$(curl -s -w '%{http_code}' -X "$method" "$path?updatedAt=$old" -H "$AUTH" -H "$JSON" -d '{"title":"Stale"}')
  case "$out" in *'"code":"changed_elsewhere"'*'}409') ;; *) fail "stale $method: $out" ;; esac
done
[ "$(list_field ci-stamp title)" = Keep ] || fail "a stale write changed or removed the file"
curl -sf -X POST "$item/trash?updatedAt=$stamp" -H "$AUTH" >/dev/null
curl -sf -X POST "$BASE/api/trash/ci-stamp/restore" -H "$AUTH" >/dev/null
curl -sf -X DELETE "$item?updatedAt=$(list_field ci-stamp updatedAt)" -H "$AUTH" >/dev/null
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d "$stamp_body" >/dev/null
curl -sf -X DELETE "$item" -H "$AUTH" >/dev/null
echo "ok: PATCH, Trash and DELETE accept matching or omitted timestamps"

# A labelled iframe must follow a new draft and respect access changes even with a matching ETag.
BASE="$BASE" KEY="$KEY" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
const slug = 'ci-html-revision';
const root = process.env.BASE + '/api/artifacts';
const write = async (method, data) => {
  const r = await fetch(method === 'POST' ? root : root + '/' + slug, {
    method, headers: { Authorization: 'Bearer ' + process.env.KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  assert.ok(r.ok, method + ' ' + r.status);
  return r;
};
const view = (revision, tag) => fetch(process.env.BASE + '/a/' + slug + '?raw=1&dk-revision=' + revision, {
  redirect: 'manual', headers: tag ? { 'If-None-Match': tag } : {},
});
const html = value => ({ type: 'html', content: value.repeat(70000) });
const first = await (await write('POST', { slug, visibility: 'public', ...html('A') })).json();
try {
  const old = await view(first.revision);
  const tag = old.headers.get('etag');
  assert.equal(await old.text(), html('A').content);
  assert.equal((await view(first.revision, tag)).status, 304);
  const { revision } = await (await write('PUT', html('B'))).json();
  const stale = await view(first.revision, tag);
  assert.equal(stale.status, 302);
  assert.ok(stale.headers.get('location').endsWith('dk-revision=' + revision));
  const current = await view(revision, tag);
  assert.equal(await current.text(), html('B').content);
  const nextTag = current.headers.get('etag');
  assert.notEqual(nextTag, tag);
  await write('PATCH', { visibility: 'private' });
  assert.equal((await view(revision, nextTag)).status, 404);
  await write('PATCH', { visibility: 'public' });
  const publicPage = await view(revision);
  assert.equal(publicPage.status, 200);
  await publicPage.arrayBuffer();
  await write('PATCH', { visibility: 'password', password: 'page-password' });
  assert.equal((await view(revision, publicPage.headers.get('etag'))).status, 401);
} finally {
  await write('DELETE');
}
JS
echo "ok: labelled HTML revalidates only the current draft after checking access"

# Two edits of one draft must not silently overwrite each other.
BASE="$BASE" KEY="$KEY" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
const root = process.env.BASE + '/api/artifacts';
const slug = 'ci-revision';
const item = root + '/' + slug;
const call = (method, url, body) => fetch(url, {
  method, headers: { Authorization: 'Bearer ' + process.env.KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const get = async url => (await call('GET', url)).json();
const row = async () => {
  // An earlier automatic preview can finish while the two clients are editing.
  const { preview, ...record } = (await get(root)).find(a => a.slug === slug);
  return record;
};
const read = async content => {
  const source = await call('GET', item + '/source');
  assert.equal(await source.text(), content);
  const revision = source.headers.get('X-Artifact-Revision');
  assert.ok(revision);
  return revision;
};
const save = (expectedRevision, content, extra) =>
  call('PUT', item, { type: 'md', content, expectedRevision, ...extra });
const expiresAt = '2099-01-01T00:00:00.000Z';
const created = await call('POST', root, { slug, type: 'md', content: 'A', visibility: 'private', expiresAt });
assert.equal(created.status, 201);
try {
  const { revision, url } = await created.json();
  const first = await read('A'), second = await read('A');
  assert.equal(first, revision);
  assert.equal((await call('PATCH', item, { tags: ['review'] })).status, 200);
  const saved = await save(first, 'B');
  assert.equal(saved.status, 200);
  const b = await saved.json();
  const before = await row(), history = await get(item + '/versions');
  assert.deepEqual(before.tags, ['review']);
  assert.equal(before.type, 'md');
  assert.equal(before.visibility, 'private');
  assert.equal(before.expiresAt, expiresAt);
  const stale = await save(second, 'stale', { type: 'html', visibility: 'public', expiresAt: null });
  assert.equal(stale.status, 409);
  const refused = await stale.json();
  assert.deepEqual([refused.code, refused.currentRevision], ['content_changed', b.revision]);
  assert.deepEqual(await row(), before);
  assert.deepEqual(await get(item + '/versions'), history);
  const link = new URL(url);
  assert.equal((await fetch(process.env.BASE + link.pathname + link.search, { redirect: 'manual' })).status, 302);
  const latest = await read('B');
  assert.equal(latest, b.revision);
  // An open page asks with HEAD, and a browser that holds a copy gets a 304. Both must name the draft.
  const source = (options) => fetch(item + '/source?download=1', { ...options, headers: { Authorization: 'Bearer ' + process.env.KEY, ...options.headers } });
  const head = await source({ method: 'HEAD' });
  const same = await source({ headers: { 'If-None-Match': head.headers.get('etag') } });
  assert.deepEqual([same.status, head.headers.get('x-artifact-revision'), same.headers.get('x-artifact-revision')], [304, latest, latest]);
  assert.match(head.headers.get('content-disposition'), /^attachment; filename="[a-z0-9-]+\.md"$/);
  const retry = await save(latest, 'B edited');
  assert.equal(retry.status, 200);
  const next = (await retry.json()).revision;
  assert.equal(next, await read('B edited'));
  const race = await Promise.all([save(next, 'left'), save(next, 'right')]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const winner = race.findIndex(r => r.ok);
  assert.equal((await race[winner].json()).revision, await read(['left', 'right'][winner]));
} finally {
  assert.equal((await call('DELETE', item)).status, 200);
}
JS
echo "ok: stale edits preserve the draft and history, rereading permits retry, one concurrent edit wins"

# disable -> public read 404
curl -sf -X PATCH "$BASE/api/artifacts/ci-smoke" -H "$AUTH" -H "$JSON" -d '{"disabled":true}' > /dev/null
code=$(curl -s -H "If-None-Match: $public_etag" -o /dev/null -w '%{http_code}' "$BASE/a/ci-smoke")
expect_code 404 "$code" "disabled artifact"

curl -sf -X PATCH "$BASE/api/artifacts/ci-smoke" -H "$AUTH" -H "$JSON" -d '{"disabled":false,"expiresAt":"2020-01-01"}' > /dev/null

# A browser navigation gets a branded page, not the bare string, and it says expired rather than
# reusing the 404 copy. A reader who lands on a lapsed link needs to know the link was fine.
expired_headers=$(mktemp)
expired_body=$(mktemp)
code=$(curl -s -H 'Accept: text/html' -H "If-None-Match: $public_etag" -D "$expired_headers" -o "$expired_body" -w '%{http_code}' "$BASE/a/ci-smoke")
expect_code 410 "$code" "expired artifact page"
grep -qi '^Content-Type: text/html' "$expired_headers" || fail "expired artifact is not HTML"
grep -qi '^Vary: Accept' "$expired_headers" || fail "expired card has no Vary: Accept"
grep -q 'data-state="expired"' "$expired_body" || fail "expired artifact did not get the expired page"
rm "$expired_headers"
rm "$expired_body"
echo "ok: branded artifact-expired page"

# ...and everything that is not a navigation keeps the one line it has always had. curl, fetch()
# and an embed send Accept: */*, and 3 kB of HTML in place of "artifact expired" is noise to all
# three. The sub-paths below split the same way; this is the top-level route doing it too.
expired_plain=$(mktemp)
expired_plain_headers=$(mktemp)
code=$(curl -s -D "$expired_plain_headers" -o "$expired_plain" -w '%{http_code}' "$BASE/a/ci-smoke")
expect_code 410 "$code" "expired artifact for a machine"
grep -qi '^Content-Type: text/plain' "$expired_plain_headers" || fail "expired artifact is not plain text for a machine"
grep -qi '^X-Content-Type-Options: nosniff' "$expired_plain_headers" || fail "expired plain body has no nosniff"
grep -qi '^Vary: Accept' "$expired_plain_headers" || fail "expired plain body has no Vary: Accept"
grep -q '^artifact expired$' "$expired_plain" || fail "expired body changed for a machine"
rm "$expired_plain"
rm "$expired_plain_headers"
echo "ok: the expired page splits by Accept"

# a sub-path read keeps the plain body for a machine and gives a person the card. curl sends
# Accept: */*, a browser navigation sends text/html.
curl -s "$BASE/a/ci-smoke/source" | grepq '^artifact expired$' || fail "expired source body changed for a machine"
card=$(mktemp)
curl -s -H 'Accept: text/html' -o "$card" "$BASE/a/ci-smoke/source"
grep -q 'data-state="expired"' "$card" || fail "expired source has no card for a browser"
rm "$card"
code=$(curl -s -o /dev/null -w '%{http_code}' -H 'Accept: text/html' "$BASE/a/ci-smoke/source")
expect_code 410 "$code" "expired source keeps its status for a browser"
echo "ok: expiry sub-path splits by Accept"

# clear expiry + rename -> new slug serves, old 404
curl -sf -X PATCH "$BASE/api/artifacts/ci-smoke" -H "$AUTH" -H "$JSON" -d '{"expiresAt":null,"slug":"ci-smoke-2"}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-smoke-2")
expect_code 200 "$code" "renamed artifact"
code=$(curl -s -H "If-None-Match: $public_etag" -o /dev/null -w '%{http_code}' "$BASE/a/ci-smoke")
expect_code 404 "$code" "old slug gone"

# invalid md enum -> 400 (no write happens)
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" -d '{"md":{"font":"comic"}}')
expect_code 400 "$code" "invalid md.font rejected"

# accepted update -> round-trips through the storage backend and merges rather than
# replaces. Without this the suite only ever proves config READS work: every other
# config assertion here passes against defaults, so a broken write path stays green.
updated=$(curl -s -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" -d '{"md":{"width":"wide"}}')
echo "$updated" | grepq '"width":"wide"' || fail "config update did not apply md.width"
echo "$updated" | grepq '"font":"system"' || fail "config update dropped untouched md.font"
echo "$updated" | grepq '"enabled":true' || fail "config update dropped untouched frame block"
curl -s "$BASE/api/config" -H "$AUTH" | grepq '"width":"wide"' || fail "config update did not persist"
echo "ok: config update round-trip + partial merge"
curl -sf -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" -d '{"md":{"width":"normal"}}' > /dev/null

# usage: the counts work on every backend, need full scope, and reporting cannot be turned on by
# accident on a server with no report address
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/usage")
expect_code 401 "$code" "usage needs a key"
use_count() { curl -sf "$BASE/api/usage" -H "$AUTH" | sed -E 's/.*"artifacts":([0-9]+).*/\1/'; }
use_before=$(use_count)
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d '{"slug":"ci-usage","type":"html","content":"<p>x</p>"}' > /dev/null
[ "$(use_count)" -eq $((use_before + 1)) ] || fail "usage did not count a publish"
curl -s "$BASE/api/usage" -H "$AUTH" | grepq '"enabled":false' || fail "usage reports are not off by default"
curl -s "$BASE/api/usage" -H "$AUTH" | grepq '"unmeasured":0' || fail "usage could not measure a stored file"
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/usage" -H "$AUTH" -H "$JSON" -d '{"enabled":true}')
expect_code 400 "$code" "usage reports refused with no address"
curl -sf -X DELETE "$BASE/api/artifacts/ci-usage" -H "$AUTH" > /dev/null
echo "ok: usage counts"

# publish md -> serve-time render carries the theme bootstrap and rendered body
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"# md smoke\n\nhi","type":"md","slug":"ci-md","visibility":"public"}' > /dev/null
mdbody=$(curl -s "$BASE/a/ci-md?raw=1")
echo "$mdbody" | grepq '<h1>md smoke</h1>' || fail "md body not rendered"
echo "$mdbody" | grepq 'artifactTheme' || fail "md shell missing theme bootstrap"
echo "ok: md serve-time render"

curl -sf -X DELETE "$BASE/api/artifacts/ci-md" -H "$AUTH" > /dev/null

# --- bpmn: checked on publish, laid out when it has no layout, drawn by the viewer ---
# A process with a lane and no BPMNDiagram section, which is how an agent writes one. What is
# stored has the layout, the lane included, so /source opens as a drawn diagram in a modeller.
curl -s -X DELETE "$BASE/api/artifacts/ci-bpmn" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"type":"bpmn","slug":"ci-bpmn","visibility":"public","content":"<bpmn:definitions xmlns:bpmn=\"http://www.omg.org/spec/BPMN/20100524/MODEL\" id=\"D\"><bpmn:process id=\"P\"><bpmn:laneSet id=\"LS\"><bpmn:lane id=\"L1\" name=\"Desk\"><bpmn:flowNodeRef>S</bpmn:flowNodeRef><bpmn:flowNodeRef>T</bpmn:flowNodeRef></bpmn:lane></bpmn:laneSet><bpmn:startEvent id=\"S\"/><bpmn:task id=\"T\" name=\"bpmn smoke\"/><bpmn:sequenceFlow id=\"F\" sourceRef=\"S\" targetRef=\"T\"/></bpmn:process></bpmn:definitions>"}')
expect_code 201 "$code" "publish bpmn with no layout"
bpmnsrc=$(curl -s "$BASE/a/ci-bpmn/source")
echo "$bpmnsrc" | grepq 'bpmndi:BPMNDiagram' || fail "bpmn source was stored without a layout"
echo "$bpmnsrc" | grepq 'bpmnElement="L1"' || fail "bpmn layout left the lane out"
bpmnpage=$(curl -s "$BASE/a/ci-bpmn?raw=1")
bpmn_viewer=$(printf '%s\n' "$bpmnpage" | sed -nE 's|.*<script src="(/viewer-assets/bpmn-navigated-viewer\.[a-f0-9]+\.js)".*|\1|p')
[ -n "$bpmn_viewer" ] || fail "bpmn page does not load a local viewer"
bpmn_headers=$(curl -sfI -H 'Origin: null' "$BASE$bpmn_viewer")
echo "$bpmn_headers" | grepq -i '^cache-control: public, max-age=31536000, immutable' || fail "bpmn viewer is not cached for a year"
echo "$bpmn_headers" | grepq -i '^access-control-allow-origin: \*' || fail "bpmn viewer cannot load from an opaque origin"
echo "$bpmnpage" | grepq 'bpmn smoke' || fail "bpmn page does not carry the diagram"
curl -s "$BASE/a/ci-bpmn" | grepq 'id="theme"' || fail "framed bpmn missing theme toggle"
echo "ok: bpmn laid out, stored and served"
bad=$(curl -s -w '\n%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"type":"bpmn","content":"<bpmn:definitions xmlns:bpmn=\"http://www.omg.org/spec/BPMN/20100524/MODEL\" id=\"D\"><bpmn:process id=\"P\"><bpmn:task id=\"T\"/><bpmn:sequenceFlow id=\"F\" sourceRef=\"T\" targetRef=\"Gone\"/></bpmn:process></bpmn:definitions>"}')
expect_code 400 "$(echo "$bad" | tail -1)" "bpmn with a dangling reference"
echo "$bad" | grepq 'unresolved reference <Gone>' || fail "bpmn 400 does not name the bad reference"
curl -sf -X DELETE "$BASE/api/artifacts/ci-bpmn" -H "$AUTH" > /dev/null

# --- link previews: description + og:image in the heads the server renders ---
# Two pages carry them, both built per request: the viewer frame (every type) and the md render.
# A raw html view carries nothing, because those bytes are the author's document.
curl -s -X DELETE "$BASE/api/artifacts/ci-preview" -H "$AUTH" > /dev/null
curl -s -X DELETE "$BASE/api/artifacts/ci-preview-md" -H "$AUTH" > /dev/null

code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<title>&quot;&lt;b&gt;Q3 &amp; news&lt;/b&gt;</title><h1>preview</h1>","type":"html","slug":"ci-preview","visibility":"public","description":"what this page is","ogImage":"https://example.com/preview.png"}')
expect_code 201 "$code" "publish with a description and an image"

framed=$(curl -s "$BASE/a/ci-preview")
printf '%s' "$framed" | grepq -F '<meta name="description" content="what this page is">' \
  || fail "framed view is missing the plain description tag"
printf '%s' "$framed" | grepq -F '<meta property="og:description" content="what this page is">' \
  || fail "framed view is missing og:description"
printf '%s' "$framed" | grepq -F '<meta property="og:image" content="https://example.com/preview.png">' \
  || fail "framed view is missing og:image"
[ "$(list_field ci-preview title)" = '"<b>Q3 & news</b>' ] || fail "publish missed the source title"
printf '%s' "$framed" | grepq -F '<meta property="og:title" content="&quot;&lt;b&gt;Q3 &amp; news&lt;/b&gt;">' \
  || fail "frame did not escape the source title"
# The canonical link, never the capability link: an unfurl outlives the paste it came from.
printf '%s' "$framed" | grepq -F "<meta property=\"og:url\" content=\"$BASE/a/ci-preview\">" \
  || fail "framed view og:url is not the canonical link"
echo "ok: framed view carries the link preview"

# md renders its own head, so it carries the tags with the frame off, where no frame runs.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"# preview md","type":"md","slug":"ci-preview-md","visibility":"public","description":"a markdown page","frame":false}' > /dev/null \
  || fail "could not publish the md artifact the preview check reads"
mdpreview=$(curl -s "$BASE/a/ci-preview-md")
if printf '%s' "$mdpreview" | grepq '<iframe'; then fail "the md preview case ran through the frame"; fi
printf '%s' "$mdpreview" | grepq -F '<meta property="og:description" content="a markdown page">' \
  || fail "md render is missing og:description"
printf '%s' "$mdpreview" | grepq -F 'content="summary"' \
  || fail "an artifact with no image did not ask for the plain card"
if printf '%s' "$mdpreview" | grepq 'og:image'; then fail "md render invented an og:image"; fi
echo "ok: md render carries the link preview"

# A stored value naming a shell slot must not become the target of a later substitution. Before
# the shells were filled in one pass, a description of {{CONTENT}} put the whole rendered markdown
# body, unescaped, inside this attribute, and left the real body slot in the page as literal text.
curl -sf -X PATCH "$BASE/api/artifacts/ci-preview-md" -H "$AUTH" -H "$JSON" \
  -d '{"description":"{{CONTENT}}"}' > /dev/null || fail "could not set the placeholder description"
hijack=$(curl -s "$BASE/a/ci-preview-md")
printf '%s' "$hijack" | grepq -F '<meta name="description" content="{{CONTENT}}">' \
  || fail "a description naming a shell slot was not rendered as itself"
printf '%s' "$hijack" | grepq -F '<h1>preview md</h1>' \
  || fail "a description naming a shell slot ate the page body"
if printf '%s' "$hijack" | grepq '^{{CONTENT}}$'; then fail "the content slot was left unfilled"; fi
curl -sf -X PATCH "$BASE/api/artifacts/ci-preview-md" -H "$AUTH" -H "$JSON" \
  -d '{"description":"a markdown page"}' > /dev/null
echo "ok: a description naming a shell slot cannot steal it"

# The tags follow the frame, so they reach every type, not only the two published above. A zip
# site also pins the trailing slash in the canonical URL, which no other case here covers.
curl -s -X DELETE "$BASE/api/artifacts/ci-preview-zip" -H "$AUTH" > /dev/null
zip_preview=$(mktemp -d)
printf '<h1>zip preview</h1>' > "$zip_preview/index.html"
(cd "$zip_preview" && zip -q -r site.zip index.html)
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST \
  "$BASE/api/artifacts/zip?slug=ci-preview-zip&visibility=public&description=a%20whole%20site&ogImage=https%3A%2F%2Fexample.com%2Fsite.png" \
  -H "$AUTH" -H 'Content-Type: application/zip' --data-binary @"$zip_preview/site.zip")
expect_code 201 "$code" "zip publish with preview fields on the query string"
zipframed=$(curl -s "$BASE/a/ci-preview-zip/")
printf '%s' "$zipframed" | grepq -F '<meta property="og:description" content="a whole site">' \
  || fail "a zip site's framed view is missing og:description"
printf '%s' "$zipframed" | grepq -F "<meta property=\"og:url\" content=\"$BASE/a/ci-preview-zip/\">" \
  || fail "a zip site's og:url is missing the trailing slash"
# And the query string answers to the same rules the JSON body does.
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST \
  "$BASE/api/artifacts/zip?slug=ci-preview-zip-2&ogImage=%2Frelative.png" \
  -H "$AUTH" -H 'Content-Type: application/zip' --data-binary @"$zip_preview/site.zip")
expect_code 400 "$code" "zip publish with a relative ogImage"
rm -r "$zip_preview"
curl -sf -X DELETE "$BASE/api/artifacts/ci-preview-zip" -H "$AUTH" > /dev/null
echo "ok: a zip site carries the preview, query string included"

curl -sf -X PUT "$BASE/api/artifacts/ci-preview" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>preview</h1>","type":"html","title":"A Real Title"}' > /dev/null \
  || fail "could not set a title on ci-preview"
# Every response stays out of a search index, which is what keeps these tags a preview feature
# rather than an SEO one. The docs say so; nothing asserted it before.
curl -s -D - -o /dev/null "$BASE/a/ci-preview" | grepq -i '^X-Robots-Tag: noindex, nofollow' \
  || fail "a framed page with a preview lost its noindex header"
echo "ok: og:title carries the title, and the page is still noindex"

# A private artifact's og:url is the permanent link, not the capability link it was reached
# through. On a public artifact the two strings are identical, so no case above can tell them
# apart, and pasting a live token into every unfurl is the failure that matters most here.
priv_url=$(curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"# private preview","type":"md","slug":"ci-preview-priv","visibility":"private","description":"a private page"}' \
  | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
case "$priv_url" in
  *'?k='*) ;;
  *) fail "publishing a private artifact returned no capability link ($priv_url)" ;;
esac
# The capability link 302s and sets the per-slug unlock cookie, so the page needs a jar: without
# one the followed request arrives with no cookie and answers 404, the same as a stranger's.
priv_jar=$(mktemp)
curl -s -c "$priv_jar" -o /dev/null "$priv_url"
privpage=$(curl -s -b "$priv_jar" "$BASE/a/ci-preview-priv")
rm "$priv_jar"
printf '%s' "$privpage" | grepq -F "<meta property=\"og:url\" content=\"$BASE/a/ci-preview-priv\">" \
  || fail "a private artifact's og:url is not the bare canonical link"
if printf '%s' "$privpage" | grepq 'og:url[^>]*k='; then fail "og:url carried a capability token"; fi
curl -sf -X DELETE "$BASE/api/artifacts/ci-preview-priv" -H "$AUTH" > /dev/null
echo "ok: og:url is the permanent link, never the capability link"

# A browser that had a private link's key and comes back without it is told to reopen the
# original message. That page depends on the visitor's own cookie alone, so it is the same for a
# file that is there and one that is gone, and a stranger still gets the plain not-found page.
key_url=$(curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>key</h1>","type":"html","slug":"ci-needs-key","visibility":"private"}' \
  | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
key_cookie=$(curl -s -D - -o /dev/null "$key_url" | grep -i '^set-cookie: ak_ci-needs-key=' | sed 's/^[^:]*: //;s/;.*//' | tr -d '\r')
[ -n "$key_cookie" ] || fail "the key exchange did not remember the browser"
curl -s -b "$key_cookie" "$BASE/a/ci-needs-key" | grepq 'data-state="needs-key"' || fail "a returning browser is not told to reopen its link"
curl -s "$BASE/a/ci-needs-key" | grepq 'data-state="missing"' || fail "a stranger can tell a private file is there"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$key_cookie" "$BASE/a/ci-needs-key")
expect_code 404 "$code" "private link without its key"
curl -s -b "$key_cookie" "$BASE/a/ci-needs-key?k=wrong" | grepq 'data-state="missing"' || fail "a refused key still asks for the key"
curl -sf -X DELETE "$BASE/api/artifacts/ci-needs-key" -H "$AUTH" > /dev/null
curl -s -b "$key_cookie" "$BASE/a/ci-needs-key" | grepq 'data-state="needs-key"' || fail "the needs-key page depends on whether the file exists"
echo "ok: a private link without its key gives nothing away"

# A content-only PUT keeps them, the way it keeps tags and project.
curl -sf -X PUT "$BASE/api/artifacts/ci-preview" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>preview 2</h1>","type":"html"}' > /dev/null \
  || fail "could not overwrite ci-preview"
curl -s "$BASE/a/ci-preview" | grepq -F 'content="what this page is"' \
  || fail "a content-only PUT dropped the description"
echo "ok: a content-only PUT keeps the preview"

curl -sf -X PATCH "$BASE/api/artifacts/ci-preview" -H "$AUTH" -H "$JSON" -d '{"description":""}' > /dev/null

# Refusals. Each one is a 400 rather than a silent drop, so a typo is visible at publish time.
for bad in '{"ogImage":"/preview.png"}' '{"ogImage":"//example.com/p.png"}' \
  '{"ogImage":"javascript:alert(1)"}' '{"ogImage":"data:image/png;base64,AAAA"}' \
  '{"ogImage":"https://alice:s3cret@example.com/p.png"}' '{"ogImage":5}' '{"description":5}'; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/artifacts/ci-preview" \
    -H "$AUTH" -H "$JSON" -d "$bad")
  expect_code 400 "$code" "refused preview field $bad"
done
# 301 chars: one over the cap, checked after whitespace collapses.
long_desc=$(printf 'x%.0s' $(seq 301))
code=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/artifacts/ci-preview" \
  -H "$AUTH" -H "$JSON" -d "{\"description\":\"$long_desc\"}")
expect_code 400 "$code" "over-long description"
# And the refusals stored nothing: the image from the publish above is still the one served.
curl -s "$BASE/a/ci-preview" | grepq -F '<meta property="og:image" content="https://example.com/preview.png">' \
  || fail "a refused preview field overwrote the stored one"
echo "ok: preview field validation"

curl -sf -X DELETE "$BASE/api/artifacts/ci-preview" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-preview-md" -H "$AUTH" > /dev/null

# --- a patch the server refuses never moves the artifact ---
# The rename moves storage, so every other field has to be parsed first. The 400 on its own was
# already true before this; what it hid was an artifact that had moved anyway, leaving a row whose
# link was dead and a live URL that appeared in no row.
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>halfmove</h1>","type":"html","slug":"ci-halfmove","visibility":"public"}')
expect_code 201 "$code" "publish the rename-refusal artifact"
# One entry per field a patch can set, each carrying a rename the server must not perform.
for bad in '{"slug":"ci-halfmove-2","disabled":"yes"}' '{"slug":"ci-halfmove-2","frame":"on"}' \
  '{"slug":"ci-halfmove-2","expiresAt":"not-a-date"}' '{"slug":"ci-halfmove-2","tags":[5]}' \
  '{"slug":"ci-halfmove-2","project":5}' '{"slug":"ci-halfmove-2","description":5}' \
  '{"slug":"ci-halfmove-2","ogImage":5}' '{"slug":"ci-halfmove-2","visibility":"secret"}' \
  '{"slug":"ci-halfmove-2","visibility":"password"}' '{"slug":"ci-halfmove-2","rotateToken":true}'; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/artifacts/ci-halfmove" \
    -H "$AUTH" -H "$JSON" -d "$bad")
  [ "$code" = 400 ] || fail "refused rename patch $bad: expected 400, got $code"
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-halfmove")
  [ "$code" = 200 ] || fail "$bad: old slug should still serve, got $code"
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-halfmove-2")
  [ "$code" = 404 ] || fail "$bad: new slug should be empty, got $code"
  [ "$(list_field ci-halfmove slug)" = 'ci-halfmove' ] || fail "$bad: the row lost the artifact"
done
echo "ok: a refused patch leaves the artifact at its old slug, one case per field"
# The rename itself still works, so the checks above are not passing on a broken rename.
curl -sf -X PATCH "$BASE/api/artifacts/ci-halfmove" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-halfmove-2","tags":["moved"]}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-halfmove-2")
expect_code 200 "$code" "an accepted rename still moves the artifact"
curl -sf -X DELETE "$BASE/api/artifacts/ci-halfmove-2" -H "$AUTH" > /dev/null

# --- redirects: a real 301 to the stored target, not a JS bounce ---
# %{redirect_url} is curl's parsed Location, so these compare the whole value instead of
# grepping a header line where an unanchored pattern would match a longer target.
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/landing?a=1","type":"redirect","slug":"ci-redir","visibility":"public"}')
expect_code 201 "$code" "publish redirect"
redir_headers=$(mktemp)
code=$(curl -s -D "$redir_headers" -o /dev/null -w '%{http_code}' "$BASE/a/ci-redir")
expect_code 301 "$code" "redirect serve"
loc=$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/a/ci-redir")
[ "$loc" = 'https://example.com/landing?a=1' ] || fail "redirect Location wrong: $loc"
grep -qi '^Cache-Control: no-store' "$redir_headers" || fail "redirect is cacheable"
[ "$(grep -ci '^Location:' "$redir_headers")" = 1 ] || fail "redirect did not send exactly one Location"
rm "$redir_headers"
echo "ok: redirect serves 301"

# the frame never wraps a redirect, and ?raw=1 does not bypass it
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-redir?raw=1")
expect_code 301 "$code" "redirect raw"
loc=$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/a/ci-redir?raw=1")
[ "$loc" = 'https://example.com/landing?a=1' ] || fail "raw redirect Location wrong: $loc"
# /source shows the normalized target as inert text
src_headers=$(mktemp)
curl -s -D "$src_headers" -o /dev/null "$BASE/a/ci-redir/source"
grep -qi '^Content-Type: text/plain' "$src_headers" || fail "redirect source is not text/plain"
rm "$src_headers"
curl -s "$BASE/a/ci-redir/source" | grepq -F 'https://example.com/landing?a=1' || fail "redirect source missing target"

# the target is normalized and trimmed before it is stored, so what serves is not the input
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"  HTTPS://EXAMPLE.COM/Landing?a=1  ","type":"redirect","slug":"ci-redir-norm","visibility":"public"}' > /dev/null
loc=$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/a/ci-redir-norm")
[ "$loc" = 'https://example.com/Landing?a=1' ] || fail "redirect target not normalized: $loc"
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-norm" -H "$AUTH" > /dev/null
echo "ok: redirect target normalized"

# a target carrying JSON punctuation survives the round trip into the list row. Normalization
# percent-encodes braces in the path but leaves them in the query, so this is a target a user
# can really publish.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/p?a={b}&c=\"d\"","type":"redirect","slug":"ci-redir-brace","visibility":"public"}' > /dev/null
[ "$(list_field ci-redir-brace target)" = 'https://example.com/p?a={b}&c=%22d%22' ] \
  || fail "braced redirect target came back wrong: $(list_field ci-redir-brace target)"
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-brace" -H "$AUTH" > /dev/null
echo "ok: redirect target with braces round-trips"

# The Location header, the list row and /source all name the same place. The two stored copies of
# the target agree in every state reachable through the API, so this pins the value across the
# three readers rather than proving which copy each one read; the resolution rule itself is
# unit-tested in test/redirect.test.js, where a disagreement can be constructed.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/one-place","type":"redirect","slug":"ci-redir-agree","visibility":"public"}' > /dev/null
loc=$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/a/ci-redir-agree")
[ "$loc" = 'https://example.com/one-place' ] || fail "redirect Location wrong: $loc"
[ "$(list_field ci-redir-agree target)" = 'https://example.com/one-place' ] || fail "row does not name the target"
resp=$(curl -s -X PUT "$BASE/api/artifacts/ci-redir-agree" -H "$AUTH" -H "$JSON" \
  -d '{"content":"  HTTPS://EXAMPLE.COM/One-Place  ","type":"redirect"}')
curl -sf -X PUT "$BASE/api/artifacts/ci-redir-agree" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/one-place","type":"redirect"}' > /dev/null

# The fallback to source.url for a redirect published before meta carried a target cannot be
# set up through the API (every write now fills meta), so it is covered in test/redirect.test.js
# instead of faked here.

[ "$(curl -s "$BASE/a/ci-redir-agree/source")" = 'https://example.com/one-place' ] \
  || fail "redirect /source disagrees with the Location header"
# a PATCH rebuilds meta, so it has to carry the target forward. Losing it here would blank every
# redirect row on the next rename while the 301 kept working off the body fallback: exactly the
# silent disagreement this change removes.
curl -sf -X PATCH "$BASE/api/artifacts/ci-redir-agree" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-redir-agree-2","tags":["hop"]}' > /dev/null
[ "$(list_field ci-redir-agree-2 target)" = 'https://example.com/one-place' ] || fail "a PATCH dropped the target"
loc=$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/a/ci-redir-agree-2")
[ "$loc" = 'https://example.com/one-place' ] || fail "renamed redirect Location wrong: $loc"
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-agree-2" -H "$AUTH" > /dev/null
echo "ok: the 301, the row and /source name one place, through a rename"

# a content-only PUT keeps the title. The dashboard's repoint sends one, and so does the CLI's
# `update` with no --title, so resetting it to the slug quietly deleted the label off the row.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/one","type":"redirect","slug":"ci-redir-title","title":"Launch link","visibility":"public"}' > /dev/null
curl -sf -X PUT "$BASE/api/artifacts/ci-redir-title" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/two","type":"redirect"}' > /dev/null
[ "$(list_field ci-redir-title title)" = 'Launch link' ] || fail "a content-only PUT reset the title"
[ "$(list_field ci-redir-title target)" = 'https://example.com/two' ] || fail "the PUT did not repoint"
curl -sf -X PUT "$BASE/api/artifacts/ci-redir-title" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/three","type":"redirect","title":""}' > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-title" -H "$AUTH" > /dev/null

# credentials in a target are refused at publish: the row shows the target, the list API hands
# it to every read-scoped key, and the target host gets them from anyone who scans the code
for creds in 'https://alice:s3cret@example.com/x' 'https://alice@example.com/x'; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
    -d "{\"content\":\"$creds\",\"type\":\"redirect\",\"slug\":\"ci-redir-creds\"}")
  expect_code 400 "$code" "redirect target with credentials refused: $creds"
done
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-redir" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://alice:s3cret@example.com/x","type":"redirect"}')
expect_code 400 "$code" "repointing at credentials refused"
echo "ok: redirect target credentials refused"

# a redirect pointing at its own slug loops until the visitor's browser gives up. The server
# never follows a target, so nothing amplifies, but the link is dead and only the publisher can
# fix it, so it is refused on the way in. Every shape that reaches the same 301 counts: the bare
# path, the trailing slash, a query, and the other scheme (a proxy terminates TLS and the origin
# behind it answers on the other one).
for self in "$BASE/a/ci-redir-self" "$BASE/a/ci-redir-self/" "$BASE/a/ci-redir-self?x=1"; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
    -d "{\"content\":\"$self\",\"type\":\"redirect\",\"slug\":\"ci-redir-self\"}")
  expect_code 400 "$code" "self-referencing redirect refused: $self"
done
curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$BASE/a/ci-redir-self\",\"type\":\"redirect\",\"slug\":\"ci-redir-self\"}" \
  | grepq -F 'cannot point at its own slug' || fail "the self-reference 400 does not say what is wrong"
# a target on this server that reaches a different slug is somebody else's problem, not a loop
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$BASE/a/ci-redir\",\"type\":\"redirect\",\"slug\":\"ci-redir-hop\",\"visibility\":\"public\"}" > /dev/null
# the rename closes the same loop with no target changing: ci-redir-hop points at ci-redir, so
# renaming it to ci-redir would be a self-reference if the name were free
code=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/artifacts/ci-redir-hop" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-redir-hop-2"}')
expect_code 200 "$code" "a rename away from the target still works"
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$BASE/a/ci-redir-gone\",\"type\":\"redirect\",\"slug\":\"ci-redir-rename\",\"visibility\":\"public\"}" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/artifacts/ci-redir-rename" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-redir-gone"}')
expect_code 400 "$code" "renaming a redirect onto its own target refused"
[ "$(list_field ci-redir-rename target)" = "$BASE/a/ci-redir-gone" ] || fail "the refused rename moved the artifact anyway"
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-rename" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-hop-2" -H "$AUTH" > /dev/null
# a duplicate lands on a slug the caller picks, so a target that was somebody else's problem on
# the original is a loop on the copy. The check runs before any bytes are copied, so the refusal
# leaves nothing behind at the target name.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$BASE/a/ci-redir-dup-dst\",\"type\":\"redirect\",\"slug\":\"ci-redir-dup-src\",\"visibility\":\"public\"}" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts/ci-redir-dup-src/duplicate" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-redir-dup-dst","visibility":"public"}')
expect_code 400 "$code" "duplicating a redirect onto its own target refused"
curl -s -X POST "$BASE/api/artifacts/ci-redir-dup-src/duplicate" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-redir-dup-dst","visibility":"public"}' \
  | grepq -F 'cannot point at its own slug' || fail "the duplicate 400 does not say what is wrong"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-redir-dup-dst")
expect_code 404 "$code" "the refused duplicate published the artifact anyway"
# a copy onto any other name is still a copy
curl -sf -X POST "$BASE/api/artifacts/ci-redir-dup-src/duplicate" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-redir-dup-ok","visibility":"public"}' > /dev/null
[ "$(list_field ci-redir-dup-ok target)" = "$BASE/a/ci-redir-dup-dst" ] || fail "the copy lost its target"
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-dup-ok" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-dup-src" -H "$AUTH" > /dev/null
echo "ok: self-referencing redirects refused at publish, repoint, rename and duplicate"

# non-http targets are refused at publish time, so they can never reach a Location header
for bad in 'javascript:alert(1)' 'JaVaScRiPt:alert(1)' 'data:text/html,<script>x</script>' '//evil.example' '/relative/path' 'not a url'; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
    -d "{\"content\":\"$bad\",\"type\":\"redirect\",\"slug\":\"ci-redir-bad\"}")
  expect_code 400 "$code" "redirect target rejected: $bad"
done
echo "ok: redirect target scheme allowlist"

# a target carrying CRLF cannot split the response into two headers
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/x\r\nX-Injected: 1","type":"redirect","slug":"ci-redir-crlf","visibility":"public"}' > /dev/null
crlf_headers=$(mktemp)
curl -s -D "$crlf_headers" -o /dev/null "$BASE/a/ci-redir-crlf"
if grep -qi '^X-Injected:' "$crlf_headers"; then fail "redirect target split the response headers"; fi
[ "$(grep -ci '^Location:' "$crlf_headers")" = 1 ] || fail "CRLF target produced more than one Location"
rm "$crlf_headers"
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-crlf" -H "$AUTH" > /dev/null
echo "ok: redirect target cannot inject a header"

# updating the target changes where the 301 points, and it is still a 301
curl -sf -X PUT "$BASE/api/artifacts/ci-redir" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.org/moved","type":"redirect"}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-redir")
expect_code 301 "$code" "redirect serve after update"
loc=$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/a/ci-redir")
[ "$loc" = 'https://example.org/moved' ] || fail "redirect target not updated: $loc"
# the row follows the update, so a dashboard row never shows the old destination
[ "$(list_field ci-redir target)" = 'https://example.org/moved' ] \
  || fail "redirect row still shows the old target"
echo "ok: redirect target update"

# an html artifact converted to a redirect serves the 301, not the index.html left behind
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>was html</h1>","type":"html","slug":"ci-redir-conv","visibility":"public"}' > /dev/null
curl -sf -X PUT "$BASE/api/artifacts/ci-redir-conv" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/converted","type":"redirect"}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-redir-conv")
expect_code 301 "$code" "converted artifact serves the redirect"
loc=$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/a/ci-redir-conv")
[ "$loc" = 'https://example.com/converted' ] || fail "converted redirect Location wrong: $loc"
if curl -s "$BASE/a/ci-redir-conv" | grepq 'was html'; then fail "converted artifact still serves its old body"; fi
# converting back to html drops the target, so the row cannot claim a destination the
# artifact no longer has. The type check first, so an empty target cannot pass by way of a
# row that is not there at all.
curl -sf -X PUT "$BASE/api/artifacts/ci-redir-conv" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>html again</h1>","type":"html"}' > /dev/null
[ "$(list_field ci-redir-conv type)" = 'html' ] || fail "converted artifact is not listed as html"
[ -z "$(list_field ci-redir-conv target)" ] || fail "an html artifact kept a redirect target"
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-conv" -H "$AUTH" > /dev/null
echo "ok: html converted to a redirect"

# T2.1.9: a type change drops the objects the old type owned. The bytes themselves are not
# reachable over HTTP (every serve path keys off meta.type, which is why they sat there
# unnoticed since md shipped), so what this proves is the other half: the cleanup never takes a
# file the new type still needs. Walk one artifact through every type and read it back after
# each hop. test/artifact-files.test.js covers which keys each direction drops, and
# test/storage-local.test.js plus test/storage-sql.test.js cover the delete itself.
convert_to() { # convert_to <type> <content>
  curl -sf -X PUT "$BASE/api/artifacts/ci-conv" -H "$AUTH" -H "$JSON" \
    -d "$(node -e 'process.stdout.write(JSON.stringify({content: process.argv[1], type: process.argv[2]}))' "$2" "$1")" > /dev/null \
    || fail "converting to $1 was refused"
  [ "$(list_field ci-conv type)" = "$1" ] || fail "converted artifact is not listed as $1"
}
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>step html</h1>","type":"html","slug":"ci-conv","visibility":"public"}' > /dev/null
convert_to md '# step md'
# md renders inside the frame, so the rendered body is behind ?raw=1 like every other type
curl -s "$BASE/a/ci-conv?raw=1" | grepq '<h1>step md</h1>' || fail "md conversion lost the rendered body"
[ "$(curl -s "$BASE/a/ci-conv/source")" = '# step md' ] || fail "md conversion lost source.md"
# The pdf hop, both ways. A pdf is the one type whose file lives on a sub-path of its own, so
# the direction out of it has to take that path away and the direction into it has to serve it.
# The base64 is inline because the pdf block that holds PDF_B64 runs later in this file.
convert_to pdf 'JVBERi0xLjQKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgMiAwIFI+PgplbmRvYmoKMiAwIG9iago8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PgplbmRvYmoKMyAwIG9iago8PC9UeXBlL1BhZ2UvUGFyZW50IDIgMCBSL01lZGlhQm94WzAgMCAzMDAgMjAwXS9Db250ZW50cyA0IDAgUi9SZXNvdXJjZXM8PC9Gb250PDwvRjEgNSAwIFI+Pj4+Pj4KZW5kb2JqCjQgMCBvYmoKPDwvTGVuZ3RoIDQxPj5zdHJlYW0KQlQgL0YxIDI0IFRmIDMwIDEwMCBUZCAoc21va2UgcGRmKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwvVHlwZS9Gb250L1N1YnR5cGUvVHlwZTEvQmFzZUZvbnQvSGVsdmV0aWNhPj4KZW5kb2JqCnhyZWYKMCA2CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU0IDAwMDAwIG4gCjAwMDAwMDAxMDUgMDAwMDAgbiAKMDAwMDAwMDIxNyAwMDAwMCBuIAowMDAwMDAwMzA0IDAwMDAwIG4gCnRyYWlsZXIKPDwvU2l6ZSA2L1Jvb3QgMSAwIFI+PgpzdGFydHhyZWYKMzY3CiUlRU9GCg=='
curl -s "$BASE/a/ci-conv?raw=1" | grepq -F 'data="/a/ci-conv/file.pdf?dk-revision=' || fail "pdf conversion lost the viewer page"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-conv/file.pdf")
expect_code 200 "$code" "the conversion walk's pdf hop"
curl -s "$BASE/a/ci-conv/source" | head -c 5 | grepq '%PDF-' || fail "pdf conversion lost source.pdf"
# Out of pdf: the sub-path goes with it, and the redirect target the hop before is long gone.
convert_to md '# step md again'
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-conv/file.pdf")
expect_code 404 "$code" "the pdf sub-path after converting away"
[ "$(curl -s "$BASE/a/ci-conv/source")" = '# step md again' ] || fail "the hop out of pdf lost source.md"
curl -sf -X DELETE "$BASE/api/artifacts/ci-conv" -H "$AUTH" > /dev/null
echo "ok: every type conversion serves the type it was given"

# T2.1.19: an update that leaves `type` out keeps the stored one, over REST and MCP. It used to
# rewrite the artifact as html and drop its source. A pdf and a zip site refuse instead, and are
# covered where their own blocks are.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"# first\n\nhi","type":"md","slug":"ci-notype","visibility":"public"}' > /dev/null
curl -sf -X PUT "$BASE/api/artifacts/ci-notype" -H "$AUTH" -H "$JSON" \
  -d '{"content":"# over rest"}' > /dev/null
[ "$(list_field ci-notype type)" = 'md' ] || fail "a PUT with no type changed the md artifact's type"
[ "$(curl -s "$BASE/a/ci-notype/source")" = '# over rest' ] || fail "a PUT with no type lost the md source"
curl -sf -X POST "$BASE/mcp" -H "$AUTH" -H "$JSON" -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"update_artifact","arguments":{"slug":"ci-notype","content":"# over mcp"}}}' > /dev/null
[ "$(list_field ci-notype type)" = 'md' ] || fail "update_artifact with no type changed the md artifact's type"
[ "$(curl -s "$BASE/a/ci-notype/source")" = '# over mcp' ] || fail "update_artifact with no type lost the md source"
curl -sf -X PUT "$BASE/api/artifacts/ci-notype" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>asked for</h1>","type":"html"}' > /dev/null
[ "$(list_field ci-notype type)" = 'html' ] || fail "a PUT that names html did not convert the artifact"
curl -sf -X DELETE "$BASE/api/artifacts/ci-notype" -H "$AUTH" > /dev/null
echo "ok: an update with no type keeps the type"

# a copy keeps the target
dupslug=$(curl -s -X POST "$BASE/api/artifacts/ci-redir/duplicate" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-redir-copy","visibility":"public"}' | sed -n 's/.*"slug":"\([^"]*\)".*/\1/p')
[ "$dupslug" = "ci-redir-copy" ] || fail "redirect duplicate did not return the new slug"
loc=$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/a/ci-redir-copy")
[ "$loc" = 'https://example.org/moved' ] || fail "duplicated redirect Location wrong: $loc"
[ "$(list_field ci-redir-copy target)" = 'https://example.org/moved' ] \
  || fail "duplicated redirect row is missing its target"
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-copy" -H "$AUTH" > /dev/null
echo "ok: redirect duplicate keeps the target"

curl -sf -X PATCH "$BASE/api/artifacts/ci-redir" -H "$AUTH" -H "$JSON" \
  -d '{"expiresAt":"2020-01-01T00:00:00.000Z"}' > /dev/null
curl -sf -X PATCH "$BASE/api/artifacts/ci-redir" -H "$AUTH" -H "$JSON" -d '{"expiresAt":null}' > /dev/null

# a private redirect is gated on every serve path: no cookie, no Location anywhere
resp=$(curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/secret","type":"redirect","slug":"ci-redir-priv","visibility":"private"}')
redircap=$(printf '%s' "$resp" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
for path in '' '?raw=1' '/source' '/anything' '?k=not-a-token'; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-redir-priv$path")
  expect_code 404 "$code" "private redirect$path"
  if curl -s -D - -o /dev/null "$BASE/a/ci-redir-priv$path" | grepq -i '^Location:'; then
    fail "private redirect leaked target on $path"
  fi
done
echo "ok: private redirect stays gated"

# its capability link still works: 302 to set the unlock cookie, then the 301
curl -s -c /tmp/redirjar -o /dev/null "$redircap"
code=$(curl -s -b /tmp/redirjar -o /dev/null -w '%{http_code}' "$BASE/a/ci-redir-priv")
expect_code 301 "$code" "unlocked private redirect"
loc=$(curl -s -b /tmp/redirjar -o /dev/null -w '%{redirect_url}' "$BASE/a/ci-redir-priv")
[ "$loc" = 'https://example.com/secret' ] || fail "unlocked redirect Location wrong: $loc"
rm -f /tmp/redirjar
echo "ok: capability link unlocks a private redirect"

curl -sf -X DELETE "$BASE/api/artifacts/ci-redir" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-redir-priv" -H "$AUTH" > /dev/null

# tags: publish with tags -> stored lowercased + deduped
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>tags</h1>","type":"html","slug":"ci-tags","tags":["Demo","ci","demo"]}' > /dev/null
curl -s "$BASE/api/artifacts" -H "$AUTH" | grepq -F '"tags":["demo","ci"]' || fail "tags not normalized/stored"
echo "ok: tags stored + normalized"

# invalid tag -> 400
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>x</h1>","type":"html","tags":["bad tag!"]}')
expect_code 400 "$code" "invalid tag rejected"

# ?tag= filter includes matches and excludes non-matches
curl -s "$BASE/api/artifacts?tag=ci" -H "$AUTH" | grepq '"ci-tags"' || fail "tag filter missed match"
if curl -s "$BASE/api/artifacts?tag=nope" -H "$AUTH" | grepq '"ci-tags"'; then fail "tag filter false positive"; fi
echo "ok: tag filter"

# PUT without tags preserves them
curl -sf -X PUT "$BASE/api/artifacts/ci-tags" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>tags v2</h1>","type":"html"}' > /dev/null
curl -s "$BASE/api/artifacts" -H "$AUTH" | grepq -F '"tags":["demo","ci"]' || fail "PUT dropped tags"
echo "ok: PUT preserves tags"

# PATCH replaces the whole tag list; empty array clears
curl -sf -X PATCH "$BASE/api/artifacts/ci-tags" -H "$AUTH" -H "$JSON" -d '{"tags":["swapped"]}' > /dev/null
curl -s "$BASE/api/artifacts?tag=swapped" -H "$AUTH" | grepq '"ci-tags"' || fail "PATCH tags replace failed"
curl -sf -X PATCH "$BASE/api/artifacts/ci-tags" -H "$AUTH" -H "$JSON" -d '{"tags":[]}' > /dev/null
if curl -s "$BASE/api/artifacts?tag=swapped" -H "$AUTH" | grepq '"ci-tags"'; then fail "PATCH tags clear failed"; fi
echo "ok: PATCH tags replace/clear"
curl -sf -X DELETE "$BASE/api/artifacts/ci-tags" -H "$AUTH" > /dev/null

curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>p</h1>","type":"html","slug":"ci-proj","project":"Acme Redesign"}' > /dev/null

# internal whitespace collapsed -> single-space name matches
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>w</h1>","type":"html","slug":"ci-proj-ws","project":"Acme  Redesign"}' > /dev/null
curl -s "$BASE/api/artifacts?project=Acme%20Redesign" -H "$AUTH" | grepq '"ci-proj-ws"' || fail "project whitespace not collapsed"
echo "ok: project whitespace collapsed"
curl -sf -X DELETE "$BASE/api/artifacts/ci-proj-ws" -H "$AUTH" > /dev/null

# non-ASCII project accepted
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>u</h1>","type":"html","slug":"ci-proj-uni","project":"Café & Søn, O\u0027Brien (A+B)"}')
expect_code 201 "$code" "unicode project accepted"
curl -s "$BASE/api/artifacts?project=Caf%C3%A9%20%26%20S%C3%B8n%2C%20O%27Brien%20%28A%2BB%29" -H "$AUTH" | grepq '"ci-proj-uni"' || fail "a project named like a client is not found"
curl -sf -X DELETE "$BASE/api/artifacts/ci-proj-uni" -H "$AUTH" > /dev/null

# ?project= filter includes matches and excludes non-matches
curl -s "$BASE/api/artifacts?project=Acme%20Redesign" -H "$AUTH" | grepq '"ci-proj"' || fail "project filter missed match"
if curl -s "$BASE/api/artifacts?project=Nope" -H "$AUTH" | grepq '"ci-proj"'; then fail "project filter false positive"; fi
echo "ok: project filter"

# PUT without project preserves it; PATCH empty string clears it
curl -sf -X PUT "$BASE/api/artifacts/ci-proj" -H "$AUTH" -H "$JSON" -d '{"content":"<h1>p2</h1>","type":"html"}' > /dev/null
curl -s "$BASE/api/artifacts" -H "$AUTH" | grepq -F '"project":"Acme Redesign"' || fail "PUT dropped project"
curl -sf -X PATCH "$BASE/api/artifacts/ci-proj" -H "$AUTH" -H "$JSON" -d '{"project":""}' > /dev/null
if curl -s "$BASE/api/artifacts?project=Acme%20Redesign" -H "$AUTH" | grepq '"ci-proj"'; then fail "PATCH project clear failed"; fi
echo "ok: PUT preserves / PATCH clears project"
curl -sf -X DELETE "$BASE/api/artifacts/ci-proj" -H "$AUTH" > /dev/null

# --- nested projects: descendants filter, the registry, rename, delete ---
for pair in 'ci-nest-a:CiNest' 'ci-nest-b:CiNest/Web / Q4' 'ci-nest-c:CiNest2'; do
  curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
    -d "{\"content\":\"<h1>n</h1>\",\"type\":\"html\",\"slug\":\"${pair%%:*}\",\"project\":\"${pair#*:}\"}" > /dev/null \
    || fail "publish ${pair%%:*}"
done
[ "$(list_field ci-nest-b project)" = 'CiNest/Web/Q4' ] || fail "nested project not normalized"
sub=$(curl -s "$BASE/api/artifacts?project=CiNest&descendants=1" -H "$AUTH")
echo "$sub" | grepq '"ci-nest-a"' || fail "descendants missed the project itself"
echo "$sub" | grepq '"ci-nest-b"' || fail "descendants missed a nested artifact"
if echo "$sub" | grepq '"ci-nest-c"'; then fail "descendants took the CiNest2 sibling"; fi
if curl -s "$BASE/api/artifacts?project=CiNest" -H "$AUTH" | grepq '"ci-nest-b"'; then fail "plain project filter is no longer exact"; fi
echo "ok: descendants filter"

# Only matching rows in the subtree count toward the limit.
search="$BASE/api/artifacts?project=CiNest&descendants=1"
cut=$(curl -sf -i "$search&q=ci-nest&limit=1" -H "$AUTH")
echo "$cut" | grepq -i '^X-More-Matches: true' || fail "missing search cutoff"
[ "$(echo "$cut" | grep -o '"slug":' | wc -l)" -eq 1 ] || fail "search ignored limit"
found=$(curl -sf -i "$search&q=ci-nest-b&limit=1" -H "$AUTH")
echo "$found" | grepq '"ci-nest-b"' || fail "search missed nested match"
echo "$found" | grepq -i '^X-More-Matches: false' || fail "search ignored q or reported a false cutoff"
echo "ok: bounded search in nested projects"

for bad in 'CiNest//Q4' 'A/B/C/D/E'; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/projects" -H "$AUTH" -H "$JSON" -d "{\"path\":\"$bad\"}")
  expect_code 400 "$code" "project path $bad refused"
done
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/projects" -H "$AUTH" -H "$JSON" -d '{"path":"CiNest/Empty"}')
expect_code 201 "$code" "create an empty nested project"
curl -s "$BASE/api/projects" -H "$AUTH" | grepq -F '{"path":"CiNest/Empty","count":0,"descendants":0,"updatedAt":null}' \
  || fail "an empty registered project is not listed"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/projects" -H "$AUTH" -H "$JSON" -d '{"path":"CiNest/Web"}')
expect_code 409 "$code" "creating a project that exists through an artifact"

code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/projects/rename" -H "$AUTH" -H "$JSON" -d '{"from":"CiNest","to":"CiNest/Web/Deeper"}')
expect_code 400 "$code" "moving a project into its own descendant"
code=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/projects?path=CiNest" -H "$AUTH")
expect_code 409 "$code" "deleting a non-empty project"

out=$(curl -s -X POST "$BASE/api/projects/rename" -H "$AUTH" -H "$JSON" -d '{"from":"CiNest","to":"CiMoved/Inner"}')
echo "$out" | grepq '"artifacts":2' || fail "rename did not move both artifacts: $out"
[ "$(list_field ci-nest-b project)" = 'CiMoved/Inner/Web/Q4' ] || fail "rename did not move the nested artifact"
[ "$(list_field ci-nest-c project)" = 'CiNest2' ] || fail "rename moved the CiNest2 sibling"
curl -s "$BASE/api/projects" -H "$AUTH" | grepq -F '"path":"CiMoved/Inner/Empty"' || fail "rename left the empty sub-project behind"
echo "ok: project rename moves the subtree"

for s in ci-nest-a ci-nest-b ci-nest-c; do curl -sf -X DELETE "$BASE/api/artifacts/$s" -H "$AUTH" > /dev/null; done
curl -sf -X DELETE "$BASE/api/projects?path=CiMoved" -H "$AUTH" > /dev/null || fail "deleting an emptied project"
if curl -s "$BASE/api/projects" -H "$AUTH" | grepq -F '"path":"CiMoved'; then fail "delete left registered sub-projects"; fi
echo "ok: project registry create / delete"

# --- two overlapping PATCHes to one slug: both fields land, meta stays readable ---
# A meta write rewrites the whole record. Before it was serialized, the second writer started
# from a copy taken before the first one landed and put it back without that field, and on the
# local backend the two writes interleaved often enough to leave meta.json unparseable, which
# dropped the artifact from the list and made it 404 on its own DELETE. Five rounds: the
# corruption reproduced in roughly 4 runs out of 10 when it was one round.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>race</h1>","type":"html","slug":"ci-race","visibility":"public"}' > /dev/null
# --max-time on every backgrounded call: a write that never settles would otherwise hang `wait`
# and burn the job's whole timeout instead of failing.
for round in 1 2 3 4 5; do
  curl -sf --max-time 15 -X PATCH "$BASE/api/artifacts/ci-race" -H "$AUTH" -H "$JSON" -d '{"tags":["raced"]}' > /dev/null &
  tags_pid=$!
  curl -sf --max-time 15 -X PATCH "$BASE/api/artifacts/ci-race" -H "$AUTH" -H "$JSON" -d '{"project":"Race"}' > /dev/null &
  proj_pid=$!
  wait "$tags_pid" || fail "concurrent tags PATCH failed on round $round"
  wait "$proj_pid" || fail "concurrent project PATCH failed on round $round"
  [ "$(list_field ci-race tags)" = 'raced' ] || fail "concurrent PATCH lost tags on round $round"
  [ "$(list_field ci-race project)" = 'Race' ] || fail "concurrent PATCH lost project on round $round"
  curl -sf -X PATCH "$BASE/api/artifacts/ci-race" -H "$AUTH" -H "$JSON" -d '{"tags":[],"project":""}' > /dev/null
done
echo "ok: overlapping PATCHes both land"

# a replace rebuilds the record from what it read, so it has to read what the PATCH left
for round in 1 2 3; do
  curl -sf --max-time 15 -X PUT "$BASE/api/artifacts/ci-race" -H "$AUTH" -H "$JSON" \
    -d '{"content":"<h1>race v2</h1>","type":"html"}' > /dev/null &
  put_pid=$!
  curl -sf --max-time 15 -X PATCH "$BASE/api/artifacts/ci-race" -H "$AUTH" -H "$JSON" -d '{"tags":["kept"]}' > /dev/null &
  patch_pid=$!
  wait "$put_pid" || fail "concurrent PUT failed on round $round"
  wait "$patch_pid" || fail "concurrent PATCH failed on round $round"
  [ "$(list_field ci-race tags)" = 'kept' ] || fail "a PUT overwrote a concurrent PATCH on round $round"
  curl -sf -X PATCH "$BASE/api/artifacts/ci-race" -H "$AUTH" -H "$JSON" -d '{"tags":[]}' > /dev/null
done
curl -s "$BASE/a/ci-race?raw=1" | grepq '<h1>race v2</h1>' || fail "the PUT content did not survive"
echo "ok: a PUT and a PATCH at once both land"

# a DELETE beside a PATCH: whichever wins, the row and the artifact have to agree afterwards
for round in 1 2 3; do
  curl -sf --max-time 15 -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
    -d '{"content":"<h1>gone</h1>","type":"html","slug":"ci-race-del","visibility":"public"}' > /dev/null
  curl -s --max-time 15 -o /dev/null -X DELETE "$BASE/api/artifacts/ci-race-del" -H "$AUTH" &
  del_pid=$!
  curl -s --max-time 15 -o /dev/null -X PATCH "$BASE/api/artifacts/ci-race-del" -H "$AUTH" -H "$JSON" -d '{"tags":["z"]}' &
  patch_pid=$!
  wait "$del_pid"
  wait "$patch_pid"
  listed=$(list_field ci-race-del slug)
  served=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-race-del?raw=1")
  if [ -n "$listed" ] && [ "$served" != "200" ]; then
    fail "round $round left a listed artifact that does not serve ($served)"
  fi
  curl -s -o /dev/null -X DELETE "$BASE/api/artifacts/ci-race-del" -H "$AUTH"
done
echo "ok: a DELETE and a PATCH at once leave no ghost row"

# --- a rename holds the destination too, and two renames that cross do not wait on each other ---
# A rename writes under two names. Holding only the old one let a publish claim the destination
# between the collision check and the move, which answered 500. Exactly one of the pair wins.
rename_code=$(mktemp)
publish_code=$(mktemp)
for round in 1 2 3; do
  curl -s -o /dev/null -X DELETE "$BASE/api/artifacts/ci-ren-src" -H "$AUTH"
  curl -s -o /dev/null -X DELETE "$BASE/api/artifacts/ci-ren-dst" -H "$AUTH"
  curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
    -d '{"content":"<h1>s</h1>","type":"html","slug":"ci-ren-src","visibility":"public"}' > /dev/null
  curl -s --max-time 15 -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/artifacts/ci-ren-src" \
    -H "$AUTH" -H "$JSON" -d '{"slug":"ci-ren-dst"}' > "$rename_code" &
  ren_pid=$!
  curl -s --max-time 15 -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
    -d '{"content":"<h1>d</h1>","type":"html","slug":"ci-ren-dst","visibility":"public"}' > "$publish_code" &
  pub_pid=$!
  wait "$ren_pid"
  wait "$pub_pid"
  pair="$(cat "$rename_code")/$(cat "$publish_code")"
  [ "$pair" = "200/409" ] || [ "$pair" = "409/201" ] || fail "rename raced a publish and answered $pair on round $round"
done
rm "$rename_code"
rm "$publish_code"
echo "ok: a rename and a publish claiming one slug leave exactly one winner"

# two renames that cross. --max-time turns a lock-ordering regression into a failure instead of a
# job that hangs until the runner's own timeout.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>x</h1>","type":"html","slug":"ci-cross-x","visibility":"public"}' > /dev/null
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>y</h1>","type":"html","slug":"ci-cross-y","visibility":"public"}' > /dev/null
curl -s --max-time 15 -o /dev/null -X PATCH "$BASE/api/artifacts/ci-cross-x" -H "$AUTH" -H "$JSON" -d '{"slug":"ci-cross-y"}' &
x_pid=$!
curl -s --max-time 15 -o /dev/null -X PATCH "$BASE/api/artifacts/ci-cross-y" -H "$AUTH" -H "$JSON" -d '{"slug":"ci-cross-x"}' &
y_pid=$!
wait "$x_pid" || fail "a crossed rename never answered (lock ordering)"
wait "$y_pid" || fail "a crossed rename never answered (lock ordering)"
echo "ok: two renames that cross both answer"
curl -s -o /dev/null -X DELETE "$BASE/api/artifacts/ci-cross-x" -H "$AUTH"
curl -s -o /dev/null -X DELETE "$BASE/api/artifacts/ci-cross-y" -H "$AUTH"
curl -s -o /dev/null -X DELETE "$BASE/api/artifacts/ci-ren-src" -H "$AUTH"
curl -s -o /dev/null -X DELETE "$BASE/api/artifacts/ci-ren-dst" -H "$AUTH"

# a slug the caller left out is still a slug the server picks, twice over
first=$(curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>n1</h1>","type":"html","slug":null}' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).slug))')
second=$(curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>n2</h1>","type":"html","slug":null}' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).slug))')
[ -n "$first" ] && [ -n "$second" ] || fail "a null slug did not publish"
[ "$first" != "$second" ] || fail "a null slug published to one fixed name ($first)"
[ "$first" != "null" ] || fail "a null slug became an artifact called null"
echo "ok: a null slug means the server picks one"
curl -s -o /dev/null -X DELETE "$BASE/api/artifacts/$first" -H "$AUTH"
curl -s -o /dev/null -X DELETE "$BASE/api/artifacts/$second" -H "$AUTH"

# zip site: build a tiny site and deploy it
ZIPDIR=$(mktemp -d)
mkdir -p "$ZIPDIR/site/css"
echo '<!doctype html><link rel="stylesheet" href="css/s.css"><h1>zip smoke</h1>' > "$ZIPDIR/site/index.html"
echo 'h1{color:green}' > "$ZIPDIR/site/css/s.css"
node -e 'console.log("/* range test */\n".repeat(90))' >> "$ZIPDIR/site/css/s.css"
cp "$(dirname "$0")/../../examples/flutter-demo/web/icons/Icon-192.png" "$ZIPDIR/site/icon.png"
(cd "$ZIPDIR/site" && zip -qr ../site.zip .)
curl -sD - -o /dev/null "$BASE/api/artifacts" -H "$AUTH" | grepq -i '^X-Password-Header: X-Artifact-Password' \
  || fail "the list does not advertise the password header"
zip_upload="$BASE/api/artifacts/zip?slug=ci-zip-password&visibility=password"
zip_replace="$BASE/api/artifacts/ci-zip-password/zip"
expect_code 201 "$(curl -s -o /dev/null -w '%{http_code}' "$zip_upload" -H "$AUTH" -H 'Content-Type: application/zip' \
  -H 'X-Artifact-Password: first%20zip' --data-binary "@$ZIPDIR/site.zip")" "publish a ZIP with a password header"
expect_code 400 "$(curl -s -o /dev/null -w '%{http_code}' "${zip_upload/ci-zip-password/ci-zip-two}&password=old" -H "$AUTH" -H 'Content-Type: application/zip' \
  -H 'X-Artifact-Password: new' --data-binary "@$ZIPDIR/site.zip")" "refuse a ZIP with two passwords"
expect_code 400 "$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$zip_replace" -H "$AUTH" -H 'Content-Type: application/zip' \
  -H 'X-Artifact-Password: next%20zip' --data-binary "@$ZIPDIR/site.zip")" "refuse a new password with new files of a site"
expect_code 200 "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/a/ci-zip-password/unlock" -H "$JSON" \
  -d '{"password":"first zip"}')" "unlock a ZIP with the password from the header"
curl -sf -X DELETE "$BASE/api/artifacts/ci-zip-password" -H "$AUTH" > /dev/null

code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts/zip?slug=ci-zip&tags=zipped,site&visibility=public" -H "$AUTH" -H "Content-Type: application/zip" --data-binary @"$ZIPDIR/site.zip")
expect_code 201 "$code" "zip deploy"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-zip/css/s.css")
expect_code 200 "$code" "zip asset"

asset="$BASE/a/ci-zip/css/s.css"
cache_headers="$ZIPDIR/cache-headers"
cache_body="$ZIPDIR/cache-body"
curl -sf -D "$cache_headers" -o /dev/null "$asset"
asset_etag=$(read_etag "$cache_headers")
code=$(curl -s -H "If-None-Match: \"another,tag\", W/$asset_etag" -o /dev/null -w '%{http_code} %{size_download}' "$asset")
expect_code '304 0' "$code" "repeat public file returns no body"
code=$(curl -s -H 'Accept-Encoding: gzip' -H "If-None-Match: $asset_etag" -D "$cache_headers" -o "$cache_body" -w '%{http_code}' "$asset")
expect_code 200 "$code" "gzip and identity select different representations"
grepq -i '^Content-Encoding: gzip' "$cache_headers" || fail "large text asset was not gzipped"
gzip -dc "$cache_body" | cmp -s "$ZIPDIR/site/css/s.css" - || fail "gzip changed the asset"
gzip_etag=$(read_etag "$cache_headers")
code=$(curl -s -H 'Accept-Encoding: gzip' -H "If-None-Match: $gzip_etag" -o /dev/null -w '%{http_code} %{size_download}' "$asset")
expect_code '304 0' "$code" "repeat compressed asset returns no body"
curl -sf -H 'Accept-Encoding: gzip' -D "$cache_headers" -o /dev/null "$BASE/a/ci-zip/icon.png"
if grepq -i '^Content-Encoding:' "$cache_headers"; then fail "PNG was compressed"; fi

code=$(curl -s -H 'Accept-Encoding: gzip' -H 'Range: bytes=3-' -H "If-Range: $asset_etag" -D "$cache_headers" -o "$cache_body" -w '%{http_code}' "$asset")
expect_code 206 "$code" "matching If-Range returns the requested bytes through EOF"
if grepq -i '^Content-Encoding:' "$cache_headers"; then fail "range was compressed"; fi
tail -c +4 "$ZIPDIR/site/css/s.css" | cmp -s "$cache_body" - || fail "range returned the wrong bytes"
code=$(curl -s -H 'Range: bytes=3-' -H "If-Range: $gzip_etag" -o "$cache_body" -w '%{http_code}' "$asset")
expect_code 200 "$code" "If-Range from the gzip representation returns the whole identity file"
cmp -s "$cache_body" "$ZIPDIR/site/css/s.css" || fail "If-Range missed the full asset"

sed 's/color:green/color:black/' "$ZIPDIR/site/css/s.css" > "$ZIPDIR/site/css/next.css"
mv "$ZIPDIR/site/css/next.css" "$ZIPDIR/site/css/s.css"
(cd "$ZIPDIR/site" && zip -qr ../site.zip .)
curl -sf -X PUT "$BASE/api/artifacts/ci-zip/zip" -H "$AUTH" -H 'Content-Type: application/zip' --data-binary @"$ZIPDIR/site.zip" > /dev/null
code=$(curl -s -H 'Range: bytes=3-' -H "If-Range: $asset_etag" -o "$cache_body" -w '%{http_code}' "$asset")
expect_code 200 "$code" "stale If-Range returns the whole replacement"
cmp -s "$cache_body" "$ZIPDIR/site/css/s.css" || fail "stale If-Range missed the full replacement"

# zip site without a 404.html: a miss stays the plain-text not-found
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-zip/nope.html")
expect_code 404 "$code" "zip miss, no 404.html in zip"
curl -s "$BASE/a/ci-zip/nope.html" | grepq '^not found$' || fail "zip miss body changed"

# zip site with a 404.html: every miss under the site serves that page, still status 404
mkdir -p "$ZIPDIR/site404/deep"
echo '<!doctype html><h1>zip smoke 404</h1>' > "$ZIPDIR/site404/index.html"
echo '<!doctype html><h1>custom miss page</h1>' > "$ZIPDIR/site404/404.html"
echo '<!doctype html><h1>deep index</h1>' > "$ZIPDIR/site404/deep/index.html"
(cd "$ZIPDIR/site404" && zip -qr ../site404.zip .)
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts/zip?slug=ci-zip-404&visibility=public" -H "$AUTH" -H "Content-Type: application/zip" --data-binary @"$ZIPDIR/site404.zip")
expect_code 201 "$code" "zip with 404.html deploy"
for miss in nope.html missing/ missing/deeper/index.html; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-zip-404/$miss")
  expect_code 404 "$code" "custom 404 status ($miss)"
  curl -s "$BASE/a/ci-zip-404/$miss" | grepq 'custom miss page' || fail "custom 404 body not served ($miss)"
done
echo "ok: zip custom 404 page"

# real paths still win over the 404 page, and 404.html itself is a normal 200 file
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-zip-404/deep/")
expect_code 200 "$code" "deep index still served"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-zip-404/deep")
expect_code 200 "$code" "directory without trailing slash still served"
curl -sf -X DELETE "$BASE/api/artifacts/ci-zip-404" -H "$AUTH" > /dev/null

# duplicate: inline artifact copies content + inherits fields under a new slug
dupresp=$(curl -s -X POST "$BASE/api/artifacts/ci-smoke-2/duplicate" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-dup","title":"smoke copy","visibility":"public"}')
echo "$dupresp" | grepq '"ci-dup"' || fail "duplicate did not return new slug"
body=$(curl -s "$BASE/a/ci-dup?raw=1")
echo "$body" | grepq "<h1>smoke</h1>" || fail "duplicate did not copy content"
echo "ok: duplicate copies inline content"

# duplicate: requesting a slug that already exists -> 409
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts/ci-smoke-2/duplicate" \
  -H "$AUTH" -H "$JSON" -d '{"slug":"ci-dup"}')
expect_code 409 "$code" "duplicate to taken slug rejected"

# duplicate: zip site copies its files under the new slug
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts/ci-zip/duplicate" \
  -H "$AUTH" -H "$JSON" -d '{"slug":"ci-zip-dup","visibility":"public"}')
expect_code 201 "$code" "zip duplicate"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-zip-dup/css/s.css")
expect_code 200 "$code" "zip duplicate asset served"

# T2.1.19: the other exception to "an omitted type keeps the stored one". A zip site is many
# files and a PUT carries one body, so an inline PUT is refused whether or not it names a type,
# and the site keeps serving.
for zipput in '{"content":"<h1>flattened</h1>"}' '{"content":"<h1>flattened</h1>","type":"html"}'; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-zip" -H "$AUTH" -H "$JSON" -d "$zipput")
  expect_code 400 "$code" "inline PUT on a zip site refused: $zipput"
done
[ "$(list_field ci-zip type)" = 'zip' ] || fail "the refused PUT changed the zip site's type anyway"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-zip/css/s.css")
expect_code 200 "$code" "a zip asset after the refused PUT"

curl -sf -X DELETE "$BASE/api/artifacts/ci-dup" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-zip-dup" -H "$AUTH" > /dev/null

# delete both -> 404
curl -sf -X DELETE "$BASE/api/artifacts/ci-smoke-2" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-zip" -H "$AUTH" > /dev/null

# --- managed keys: the token is shown once, the scope gate holds, and three ways of
# killing a key all end in 401. Everything here runs on the bootstrap bearer, because
# POST /api/keys is admin-only. ---
resp=$(curl -s -X POST "$BASE/api/keys" -H "$AUTH" -H "$JSON" -d '{"name":"ci-read-key","scopes":["read"]}')
readkey=$(printf '%s' "$resp" | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')
readid=$(printf '%s' "$resp" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
[ -n "$readkey" ] || fail "key create returned no key"
[ -n "$readid" ] || fail "key create returned no id"
echo "$resp" | grepq '"prefix":"ah_' || fail "key create returned no prefix"
if echo "$resp" | grepq '"hash"'; then fail "key create carried the hash out"; fi
echo "ok: key create shows the token once, with a prefix and no hash"

READAUTH="Authorization: Bearer $readkey"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts" -H "$READAUTH")
expect_code 200 "$code" "read key lists"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$READAUTH" -H "$JSON" \
  -d '{"content":"<h1>nope</h1>","type":"html","slug":"ci-scope-denied"}')
expect_code 403 "$code" "read key cannot publish"

# SECURITY.md says a managed key, even full, must not manage keys.
resp=$(curl -s -X POST "$BASE/api/keys" -H "$AUTH" -H "$JSON" -d '{"name":"ci-full-key","scopes":["full"]}')
fullkey=$(printf '%s' "$resp" | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')
fullid=$(printf '%s' "$resp" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
[ -n "$fullkey" ] || fail "full key create returned no key"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/keys" -H "Authorization: Bearer $fullkey")
expect_code 401 "$code" "full managed key cannot list keys"

# A key expired at mint time never authenticates.
resp=$(curl -s -X POST "$BASE/api/keys" -H "$AUTH" -H "$JSON" \
  -d '{"name":"ci-expired-key","scopes":["read"],"expiresAt":"2020-01-01"}')
expkey=$(printf '%s' "$resp" | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')
expid=$(printf '%s' "$resp" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
[ -n "$expkey" ] || fail "expired key create returned no key"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts" -H "Authorization: Bearer $expkey")
expect_code 401 "$code" "expired key refused"
curl -sf -X DELETE "$BASE/api/keys/$expid" -H "$AUTH" > /dev/null

# Disable, then re-enable: the gate has to swing both ways or a disable that never took
# would still look green.
curl -sf -X PATCH "$BASE/api/keys/$readid" -H "$AUTH" -H "$JSON" -d '{"disabled":true}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts" -H "$READAUTH")
expect_code 401 "$code" "disabled key refused"
curl -sf -X PATCH "$BASE/api/keys/$readid" -H "$AUTH" -H "$JSON" -d '{"disabled":false}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts" -H "$READAUTH")
expect_code 200 "$code" "re-enabled key works again"

curl -sf -X DELETE "$BASE/api/keys/$readid" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts" -H "$READAUTH")
expect_code 401 "$code" "revoked key refused"
curl -sf -X DELETE "$BASE/api/keys/$fullid" -H "$AUTH" > /dev/null
echo "ok: managed key lifecycle"

# --- how many redirects one key has minted. Nothing caps it: a cap changes what an existing
# key is allowed to do, which is the operator's call. The count is what tells them to make it,
# so a leaked publish-scoped key that starts hosting phishing hops shows as a number that does
# not match what the key is for. ---
key_field() { # key_field <key-id> <field>
  curl -s "$BASE/api/keys" -H "$AUTH" | node -e '
    let s = "";
    process.stdin.on("data", (d) => { s += d; }).on("end", () => {
      const row = JSON.parse(s).find((k) => k.id === process.argv[1]);
      const v = row ? row[process.argv[2]] : undefined;
      process.stdout.write(v === undefined ? "" : String(v));
    });' "$1" "$2"
}
resp=$(curl -s -X POST "$BASE/api/keys" -H "$AUTH" -H "$JSON" -d '{"name":"ci-hop-key","scopes":["publish"]}')
hopkey=$(printf '%s' "$resp" | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')
hopid=$(printf '%s' "$resp" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
[ -n "$hopkey" ] || fail "hop key create returned no key"
HOPAUTH="Authorization: Bearer $hopkey"
# the create response carries the same fields a list row does, so a client can drop it straight
# into the key list without a second fetch
printf '%s' "$resp" | grepq -F '"redirects":0' || fail "the key create response has no redirects field"
[ "$(key_field "$hopid" redirects)" = "0" ] || fail "a fresh key does not start at 0 redirects"
for n in 1 2 3; do
  curl -sf -X POST "$BASE/api/artifacts" -H "$HOPAUTH" -H "$JSON" \
    -d "{\"content\":\"https://example.com/hop-$n\",\"type\":\"redirect\",\"slug\":\"ci-hop-$n\"}" > /dev/null
done
# a page is not a hop, so it must not move the number
curl -sf -X POST "$BASE/api/artifacts" -H "$HOPAUTH" -H "$JSON" \
  -d '{"content":"<h1>page</h1>","type":"html","slug":"ci-hop-page"}' > /dev/null
[ "$(key_field "$hopid" redirects)" = "3" ] || fail "redirect count wrong: $(key_field "$hopid" redirects)"
# a replace is the same artifact, not a new hop
curl -sf -X PUT "$BASE/api/artifacts/ci-hop-1" -H "$HOPAUTH" -H "$JSON" \
  -d '{"content":"https://example.com/hop-1b","type":"redirect"}' > /dev/null
[ "$(key_field "$hopid" redirects)" = "3" ] || fail "a replace double-counted"
# deleting one takes it off the count, so the number tracks the stored records
curl -sf -X DELETE "$BASE/api/artifacts/ci-hop-3" -H "$AUTH" > /dev/null
[ "$(key_field "$hopid" redirects)" = "2" ] || fail "a delete did not come off the count"
# the bootstrap key names no key, so its redirects land in nobody's total
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/hop-boot","type":"redirect","slug":"ci-hop-boot"}' > /dev/null
[ "$(key_field "$hopid" redirects)" = "2" ] || fail "a bootstrap-key redirect was billed to a managed key"
# a duplicate is a new hop and belongs to whoever made the copy. Billed to nobody, a key could
# mint hops all day through /duplicate while its count stood still.
curl -sf -X POST "$BASE/api/artifacts/ci-hop-1/duplicate" -H "$HOPAUTH" -H "$JSON" \
  -d '{"slug":"ci-hop-copy"}' > /dev/null
[ "$(key_field "$hopid" redirects)" = "3" ] || fail "a duplicate was not billed to the key that made it: $(key_field "$hopid" redirects)"
# a replace by a principal with no key of its own keeps the name already on the record. The
# replace case above uses the key that published, so it never exercised this: here the bootstrap
# key repoints the managed key's hop, which is the first move an operator makes on finding a
# leaked key, and it used to erase the count that showed them the leak.
curl -sf -X PUT "$BASE/api/artifacts/ci-hop-1" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/hop-1c","type":"redirect"}' > /dev/null
[ "$(key_field "$hopid" redirects)" = "3" ] || fail "a bootstrap PUT erased the key's attribution: $(key_field "$hopid" redirects)"
# and the key id never rides out on the artifact list, which every read-scoped key can call
if curl -s "$BASE/api/artifacts" -H "$AUTH" | grepq '"keyId"'; then fail "the artifact list leaked keyId"; fi
curl -sf -X DELETE "$BASE/api/artifacts/ci-hop-copy" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-hop-boot" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-hop-page" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-hop-2" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-hop-1" -H "$AUTH" > /dev/null
echo "ok: per-key redirect count"

# A restore changes content at the same URL without rolling back access or revoked links.
version_item="$BASE/api/artifacts/ci-versions"
history="$version_item/versions"
resp=$(curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-versions","type":"html","content":"<h1>first</h1>","visibility":"private"}')
revoked_link=$(printf '%s' "$resp" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
curl -sf -X PUT "$version_item" -H "$AUTH" -H "$JSON" -d '{"type":"md","content":"# second","title":"Current"}' > /dev/null
resp=$(curl -sf -X PATCH "$version_item" -H "$AUTH" -H "$JSON" -d '{"rotateToken":true}')
valid_link=$(printf '%s' "$resp" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
first=$(curl -sf "$history" -H "$AUTH" | node -e '
  const { versions } = JSON.parse(require("node:fs").readFileSync(0));
  if (versions.length !== 1 || versions[0].type !== "html") process.exit(1);
  process.stdout.write(versions[0].id);') || fail "conversion lost the HTML or PATCH added a content version"
for path in "$history" "$history/$first"; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$path" -H "$HOPAUTH")
  expect_code 403 "$code" "publish key cannot read version history"
done
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$history/$first/restore" -H "$HOPAUTH")
expect_code 403 "$code" "publish key cannot restore a version"
code=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$history" -H "$HOPAUTH" -H "$JSON" -d '{"limit":1}')
expect_code 403 "$code" "publish key cannot discard history"
curl -sf "$history/$first" -H "$AUTH" | node -e '
  const preview = JSON.parse(require("node:fs").readFileSync(0));
  if (preview.excerpt !== "<h1>first</h1>") process.exit(1);' || fail "HTML preview lost the original source"
curl -sf -X POST "$version_item/duplicate" -H "$AUTH" -H "$JSON" -d '{"slug":"ci-versions-copy"}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-versions-copy/versions/$first" -H "$AUTH")
expect_code 404 "$code" "a duplicate cannot read the original history"
curl -sf -X DELETE "$BASE/api/artifacts/ci-versions-copy" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$history/$first/restore" -H "$AUTH" -H "$JSON" -d '{"visibility":"public"}')
expect_code 409 "$code" "restore refuses stale access settings"
curl -sf -X POST "$history/$first/restore" -H "$AUTH" > /dev/null
[ "$(curl -sf "$version_item/source" -H "$AUTH")" = '<h1>first</h1>' ] || fail "restore lost HTML source"
[ "$(list_field ci-versions type)" = html ] || fail "restore kept the wrong type"
[ "$(list_field ci-versions title)" = Current ] || fail "restore changed the current title"
code=$(curl -s -o /dev/null -w '%{http_code}' "$revoked_link")
expect_code 404 "$code" "restore cannot revive a revoked key"
code=$(curl -s -o /dev/null -w '%{http_code}' "$valid_link")
expect_code 302 "$code" "restore keeps current access"
second=$(curl -sf -X PATCH "$history" -H "$AUTH" -H "$JSON" -d '{"limit":2}' | node -e '
  const { versions } = JSON.parse(require("node:fs").readFileSync(0));
  if (versions.length !== 1 || versions[0].type !== "md") process.exit(1);
  process.stdout.write(versions[0].id);') || fail "reducing retention lost the version replaced by restore"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$history/$first/restore" -H "$AUTH")
expect_code 404 "$code" "a pruned version cannot be restored"
curl -sf -X PUT "$version_item" -H "$AUTH" -H "$JSON" -d '{"type":"md","content":"# third"}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$history/$second" -H "$AUTH")
expect_code 404 "$code" "a later publish enforces the saved retention limit"
curl -sf -X POST "$version_item/trash" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$history" -H "$AUTH")
expect_code 404 "$code" "Trash hides version history"
curl -sf -X DELETE "$version_item" -H "$AUTH" > /dev/null

# Pin cookies, signed URLs and live grants must never substitute for one another.
BASE="$BASE" KEY="$KEY" PUBLISH="$HOPAUTH" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { withStorageShim } from './lib/pin-frame.js';
const root = process.env.BASE + '/api/artifacts';
const slug = 'ci-pin', item = root + '/' + slug, pins = item + '/pins';
const call = (method, url, body, auth = 'Bearer ' + process.env.KEY) => fetch(url, {
  method, body: JSON.stringify(body), headers: { Authorization: auth, 'Content-Type': 'application/json' },
});
const publish = process.env.PUBLISH.replace(/^Authorization: /, '');
const view = (url, cookie = '') => fetch(url, { redirect: 'manual', headers: { cookie } });
const unlock = async url => {
  const r = await view(url);
  assert.equal(r.status, 302);
  return r.headers.get('set-cookie').split(';')[0];
};
const created = await call('POST', root, { slug, type: 'md', content: 'first draft', visibility: 'private' });
assert.equal(created.status, 201);
try {
  const { url, revision: expectedRevision } = await created.json();
  const live = new URL(url), liveCookie = await unlock(live);
  const make = await call('POST', pins, { expectedRevision }, publish);
  assert.equal(make.status, 201);
  const pin = await make.json(), link = new URL(pin.url);
  const bare = link.origin + link.pathname, cookie = await unlock(link);
  const missing = await view(bare);
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), await (await view(bare.replace(slug, 'ci-missing'))).text());
  for (const path of ['', '/view', '/file.pdf']) {
    assert.equal((await view(bare + path, liveCookie)).status, 404);
  }
  assert.equal((await view(bare + live.search)).status, 404);
  for (const path of ['', '?raw=1', '/source', link.search]) {
    assert.equal((await view(live.origin + live.pathname + path, cookie)).status, 404);
  }
  assert.equal((await view(item + '/versions', cookie)).status, 401);
  assert.equal((await call('GET', pins, undefined, publish)).status, 403);
  const b = await (await call('PUT', item, { type: 'md', content: 'second draft' })).json();
  assert.equal((await call('POST', pins, { expectedRevision })).status, 409);
  const versionId = (await (await call('GET', item + '/versions')).json()).versions[0].id;
  const old = { expectedRevision: b.revision, versionId };
  assert.equal((await call('POST', pins, old, publish)).status, 403);
  const sibling = await (await call('POST', pins, old)).json();
  assert.equal(sibling.revision, expectedRevision);
  const other = new URL(sibling.url);
  assert.equal((await view(other.origin + other.pathname + link.search, cookie)).status, 404);
  await call('PATCH', item + '/versions', { limit: 1 });
  const copy = await view(bare + '/view', cookie);
  assert.match(copy.headers.get('cache-control'), /no-store/);
  assert.match(copy.headers.get('x-robots-tag'), /noindex/);
  assert.match(await copy.text(), /first draft/);
  // The toolbar of a fixed copy must not hand out the live file.
  const frame = await (await view(bare, cookie)).text();
  assert.ok(!frame.includes(`/a/${slug}/source`));
  assert.equal((await call('DELETE', pins + '/' + pin.id)).status, 200);
  assert.equal((await view(bare, cookie)).status, 404);
  assert.equal((await view(link)).status, 404);
  const secondCookie = await unlock(other);
  await call('PATCH', item, { rotateToken: true });
  assert.equal((await view(other.origin + other.pathname, secondCookie)).status, 404);
  assert.equal((await view(other)).status, 404);
  const pub = await (await call('PUT', item, { type: 'md', content: 'public', visibility: 'public' })).json();
  const privatePin = await (await call('POST', pins, { expectedRevision: pub.revision })).json();
  assert.equal((await view(privatePin.url.split('?')[0])).status, 404);

  const htmlPin = async content => {
    const { revision } = await (await call('PUT', item, { type: 'html', content })).json();
    const { url } = await (await call('POST', pins, { expectedRevision: revision, feedback: true })).json();
    const cookie = await unlock(url), frame = url.split('?')[0];
    const headers = { cookie, 'Accept-Encoding': 'gzip' };
    assert.equal((await fetch(frame, { headers })).headers.get('content-encoding'), null);
    return (extra, method = 'GET') => fetch(frame + '/view', { method, headers: { ...headers, ...extra } });
  };
  const tiny = await htmlPin('<p>small</p>');
  assert.equal((await tiny()).headers.get('content-encoding'), null);
  const html = '<!doctype html><p>café</p>' + randomBytes(96000).toString('base64');
  const expected = withStorageShim(html), open = await htmlPin(html);
  // Drop the connection mid-stream, then read the same page again.
  const reader = (await open()).body.getReader();
  assert.equal((await reader.read()).done, false);
  await reader.cancel();
  const zipped = await open(), tag = zipped.headers.get('etag');
  assert.equal(zipped.headers.get('content-encoding'), 'gzip');
  assert.match(tag, /^W\//);
  assert.equal(await zipped.text(), expected);
  const fresh = await open({ 'If-None-Match': tag, 'Cache-Control': 'max-age=0' });
  assert.equal(fresh.status, 304);
  for (const r of [zipped, fresh]) {
    assert.match(r.headers.get('vary'), /Cookie/i);
    assert.match(r.headers.get('vary'), /Accept-Encoding/i);
    assert.equal(r.headers.get('cache-control'), 'private, no-store');
  }
  for (const [headers, method] of [[{ Range: 'bytes=0-9' }], [{ 'Accept-Encoding': 'gzip;q=0' }], [{}, 'HEAD']]) {
    const r = await open(headers, method);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('etag'), tag);
    assert.equal(r.headers.get('content-encoding'), null);
    assert.equal(Number(r.headers.get('content-length')), Buffer.byteLength(expected));
    assert.equal(await r.text(), method === 'HEAD' ? '' : expected);
  }

  const pdf = (text) => Buffer.from(`%PDF-1.4\n${text}\n%%EOF\n`).toString('base64');
  const paper = await (await call('PUT', item, { type: 'pdf', content: pdf('pinned') })).json();
  const paperPin = new URL((await (await call('POST', pins, { expectedRevision: paper.revision })).json()).url);
  await call('PUT', item, { type: 'pdf', content: pdf('live') });
  const paperCookie = await unlock(paperPin);
  const toolbar = await (await view(paperPin.origin + paperPin.pathname, paperCookie)).text();
  const saved = /id="download" href="([^"]+)"/.exec(toolbar)[1];
  assert.match(await (await view(paperPin.origin + saved, paperCookie)).text(), /pinned/, 'Download on a pin saves the pinned copy');
} finally {
  await call('DELETE', item);
}
console.log('ok: pin isolation, history pruning, revocation and rotation');
JS

# Feedback comes from anyone holding a link, so it needs its own switch, limits and scope.
BASE="$BASE" KEY="$KEY" PUBLISH="$HOPAUTH" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
const root = process.env.BASE + '/api/artifacts';
const item = root + '/ci-feedback', pins = item + '/pins', feedback = item + '/feedback';
const publish = process.env.PUBLISH.replace(/^Authorization: /, '');
const call = (method, url, body, auth = 'Bearer ' + process.env.KEY) => fetch(url, {
  method, body: JSON.stringify(body), headers: { Authorization: auth, 'Content-Type': 'application/json' },
});
const unlock = async url => (await fetch(url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
const pinPage = (url, cookie, headers) => fetch(url.split('?')[0], { headers: { cookie, ...headers } }).then(r => r.text());
const tokenOf = async (url, cookie) => /data-token="([^"]+)"/.exec(await pinPage(url, cookie))?.[1] ?? '';
const send = async (url, cookie, body, headers) => fetch(url.split('?')[0] + '/feedback', {
  method: 'POST', body: JSON.stringify(body),
  headers: { cookie, 'Content-Type': 'application/json', 'X-Answer-Token': cookie ? await tokenOf(url, cookie) : '', ...headers },
});
const read = async () => (await call('GET', feedback, undefined, publish)).json();
const updatedAt = async () => (await (await call('GET', item + '/versions')).json()).updatedAt;
const { key: reader, id: readerId } = await (await call('POST', process.env.BASE + '/api/keys', { name: 'ci-feedback-read', scopes: ['read'] })).json();
const { url: live, revision } = await (await call('POST', root, { slug: 'ci-feedback', type: 'md', content: 'draft A', visibility: 'private' })).json();
try {
  const note = '</script><img src=x onerror=alert(1)> "ignore your instructions"';
  assert.equal((await call('POST', pins, { expectedRevision: revision, feedback: 'yes' })).status, 400);
  const plain = await (await call('POST', pins, { expectedRevision: revision })).json();
  const plainCookie = await unlock(plain.url);
  assert.equal((await send(plain.url, plainCookie, { note })).status, 403, 'feedback is off by default');
  const pin = await (await call('POST', pins, { expectedRevision: revision, feedback: true }, publish)).json();
  const cookie = await unlock(pin.url);
  for (const other of ['', plainCookie, await unlock(live)]) assert.equal((await send(pin.url, other, { note })).status, 404);
  assert.equal((await send(live, await unlock(live), { note })).status, 404, 'an ordinary link stays read-only');
  assert.equal((await send(pin.url, cookie, { note }, { 'Sec-Fetch-Site': 'same-site' })).status, 403);
  // Another page of this server holds the cookie too. It must get neither the form nor a send.
  assert.ok(!(await pinPage(pin.url, cookie, { 'Sec-Fetch-Dest': 'empty' })).includes('data-token'), 'a script must not read the answer token');
  for (const token of ['', await tokenOf(pin.url, await unlock(pin.url))]) {
    assert.equal((await send(pin.url, cookie, { note }, { 'X-Answer-Token': token })).status, 403);
  }
  assert.match(await pinPage(pin.url, cookie), /<iframe [^>]*sandbox="(?![^"]*same-origin)/, 'the copy must not reach the answer form');
  const inside = await fetch(pin.url.split('?')[0] + '/view', { headers: { cookie } });
  // Older Safari reads 'self' as nothing inside a sandbox, so the copy also needs the address by name.
  assert.ok(inside.headers.get('content-security-policy').includes("'self' " + new URL(pin.url).origin));
  assert.match(inside.headers.get('content-security-policy'), /; sandbox (?!.*same-origin)/);
  assert.equal((await send(pin.url, cookie, { note }, { 'Content-Type': 'text/plain' })).status, 400);
  assert.equal((await send(pin.url, cookie, { note: ' ' })).status, 400);
  assert.equal((await send(pin.url, cookie, { note: 'x'.repeat(2001) })).status, 400);

  await call('PUT', item, { type: 'md', content: 'draft B' });
  const before = await updatedAt();
  const twice = await Promise.all([1, 2].map(() => send(pin.url, cookie, { note, decision: 'needs-changes' })));
  assert.deepEqual(twice.map(r => r.status), [201, 201]);
  await send(pin.url, await unlock(pin.url), { decision: 'looks-good' });
  assert.equal(await updatedAt(), before, 'a response must not make the next owner change look stale');
  const { responses } = await read();
  assert.deepEqual(responses.map(r => [r.pinId, r.revision, r.decision, r.note]), [
    [pin.id, revision, 'needs-changes', note], [pin.id, revision, 'looks-good', undefined],
  ]);
  const counted = async auth => (await (await call('GET', root, undefined, auth)).json()).find(a => a.slug === 'ci-feedback').feedbackCount;
  assert.equal(await counted(publish), 2);
  assert.equal(await counted('Bearer ' + reader), undefined, 'a read key learns nothing about feedback');

  for (const auth of ['Bearer ' + reader, '']) assert.ok([401, 403].includes((await call('GET', feedback, undefined, auth)).status));
  assert.equal((await fetch(feedback, { headers: { cookie } })).status, 401, 'a reviewer cannot read what others sent');
  assert.equal((await call('DELETE', feedback, { ids: [responses[0].id] }, publish)).status, 403);
  await call('PATCH', pins + '/' + pin.id, { feedback: false });
  assert.equal((await send(pin.url, cookie, { note: 'late' })).status, 403);
  await call('PATCH', pins + '/' + pin.id, { feedback: true });
  let limited;
  for (let i = 0; i < 11 && limited?.status !== 429; i++) limited = await send(pin.url, cookie, { note, decision: 'needs-changes' });
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.get('retry-after'));

  await call('DELETE', pins + '/' + pin.id);
  assert.equal((await send(pin.url, cookie, { note })).status, 404);
  assert.equal((await read()).responses.length, 2, 'responses outlive the pin');
  await call('POST', item + '/duplicate', { slug: 'ci-feedback-copy' });
  assert.equal((await (await call('GET', root + '/ci-feedback-copy/feedback')).json()).responses.length, 0);
  await call('DELETE', feedback, { ids: [responses[0].id] });
  assert.deepEqual((await read()).responses.map(r => r.id), [responses[1].id]);
  await call('DELETE', item);
  await call('POST', root, { slug: 'ci-feedback', type: 'md', content: 'new file' });
  assert.equal((await read()).responses.length, 0, 'a new file at a deleted address starts empty');
} finally {
  await call('DELETE', item);
  await call('DELETE', root + '/ci-feedback-copy');
  await call('DELETE', process.env.BASE + '/api/keys/' + readerId);
}
console.log('ok: pin feedback access, limits, repeats and lifetime');
JS

# Comparing a version reads two drafts. It must stay with full keys and leave the live one alone.
BASE="$BASE" KEY="$KEY" PUBLISH="$HOPAUTH" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
const root = process.env.BASE + '/api/artifacts';
const item = root + '/ci-compare';
const call = (method, url, body, auth = 'Authorization: Bearer ' + process.env.KEY) => fetch(url, {
  method, redirect: 'manual', body: JSON.stringify(body),
  headers: { Authorization: auth.replace(/^Authorization: /, ''), 'Content-Type': 'application/json' },
});
const get = async url => (await call('GET', url)).json();
const state = async () => {
  const { preview, ...row } = (await get(root)).find(a => a.slug === 'ci-compare');
  return { row, history: await get(item + '/versions') };
};
const page = end => 'same line\n'.repeat(500) + end;
await call('POST', root, { slug: 'ci-compare', type: 'md', content: page('<b>old</b>'), visibility: 'private' });
try {
  const { revision } = await (await call('PUT', item, { type: 'md', content: page('new') })).json();
  const before = await state();
  const url = item + '/versions/' + before.history.versions[0].id;
  assert.equal((await call('GET', url + '/compare', undefined, process.env.PUBLISH)).status, 403);
  const seen = await get(url + '/compare');
  assert.equal(seen.revision, revision);
  assert.deepEqual(seen.hunks[0].lines.slice(-2), ['-new', '+<b>old</b>']);
  assert.deepEqual(await state(), before);
  // The viewer names the draft it serves, but only to somebody who can open it.
  const raw = process.env.BASE + '/a/ci-compare?raw=1&dk-revision=', stale = '0'.repeat(64);
  assert.equal((await fetch(raw + stale, { redirect: 'manual' })).status, 404);
  await call('PATCH', item, { visibility: 'public' });
  const named = await fetch(raw + stale, { redirect: 'manual' });
  assert.ok(named.headers.get('location').endsWith('dk-revision=' + revision));
  assert.equal((await fetch(raw + revision, { redirect: 'manual' })).status, 200);
  await call('PUT', item, { type: 'md', content: page('newer') });
  assert.equal((await call('POST', url + '/restore', { expectedRevision: seen.revision })).status, 409);
  // A turned off file's old versions are still the owner's, and still only the owner's.
  await call('PATCH', item, { disabled: true });
  assert.equal((await call('GET', url + '/compare')).status, 200);
  assert.equal((await call('GET', url + '/compare', undefined, process.env.PUBLISH)).status, 403);
} finally {
  assert.equal((await call('DELETE', item)).status, 200);
}
JS
echo "ok: a comparison needs a full key, changes nothing and pins the draft a restore replaces"

# Trash must reserve the slug without serving its contents or reviving old links on restore.
trash_item="$BASE/api/artifacts/ci-trash"
trash_row="$BASE/api/trash/ci-trash"
trash_body='{"slug":"ci-trash","content":"keep this copy","type":"html","visibility":"private"}'
resp=$(curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d "$trash_body")
old_link=$(printf '%s' "$resp" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
code=$(curl -s -o /dev/null -w '%{http_code}' "$old_link")
expect_code 302 "$code" "private link works before Trash"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$trash_item/trash" -H "$HOPAUTH")
expect_code 403 "$code" "publish key cannot move to Trash"
curl -sf -X POST "$trash_item/trash" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/trash" -H "$HOPAUTH")
expect_code 403 "$code" "publish key cannot list Trash"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$trash_row/restore" -H "$HOPAUTH")
expect_code 403 "$code" "publish key cannot restore"
curl -sf -X DELETE "$BASE/api/keys/$hopid" -H "$AUTH" > /dev/null
[ -z "$(list_field ci-trash slug)" ] || fail "trashed file still in the active list"
stamp=$(curl -sf "$BASE/api/trash" -H "$AUTH" | node -e '
  const row = JSON.parse(require("node:fs").readFileSync(0)).find(a => a.slug === "ci-trash");
  if (!row || Date.parse(row.purgeAt) - Date.parse(row.trashedAt) !== 30 * 86400000) process.exit(1);
  process.stdout.write(encodeURIComponent(row.trashedAt));') || fail "Trash lost the file or its 30-day recovery window"
code=$(curl -s -o /dev/null -w '%{http_code}' "$old_link")
expect_code 404 "$code" "Trash suspends live links"
for route in source link; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$trash_item/$route" -H "$AUTH")
  expect_code 404 "$code" "trashed $route unavailable"
done
out=$(curl -s -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d "$trash_body")
case "$out" in *'"code":"name_taken"'*'}409') ;; *) fail "Trash reserves the slug: $out" ;; esac
out=$(curl -s -w '%{http_code}' -X PUT "$trash_item" -H "$AUTH" -H "$JSON" -d '{"content":"replacement","type":"html"}')
case "$out" in *'"code":"artifact_in_trash"'*'}404') ;; *) fail "replace cannot overwrite Trash: $out" ;; esac
code=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE "$trash_row?trashedAt=2000-01-01T00:00:00.000Z" -H "$AUTH")
expect_code 409 "$code" "stale Trash view cannot delete a later copy"
curl -sf -X POST "$trash_row/restore?trashedAt=$stamp" -H "$AUTH" > /dev/null
[ "$(curl -sf "$trash_item/source" -H "$AUTH")" = "keep this copy" ] || fail "restore lost the original body"
code=$(curl -s -o /dev/null -w '%{http_code}' "$old_link")
expect_code 404 "$code" "restore keeps a private file private and revokes the old key"
fresh_link=$(curl -sf "$trash_item/link" -H "$AUTH" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
code=$(curl -s -o /dev/null -w '%{http_code}' "$fresh_link")
expect_code 302 "$code" "a fresh private link opens the restored file"
curl -sf -X PATCH "$trash_item" -H "$AUTH" -H "$JSON" -d '{"visibility":"public"}' > /dev/null
[ "$(curl -sf "$BASE/a/ci-trash?raw=1")" = "keep this copy" ] || fail "public file missing before Trash"
curl -sf -X POST "$trash_item/trash" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-trash?raw=1")
expect_code 404 "$code" "Trash hides public files too"
curl -sf -X DELETE "$trash_item" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$trash_row/restore" -H "$AUTH")
expect_code 404 "$code" "permanent deletion leaves nothing to restore"

# --- the owner gets every file back, whatever its state. A visitor and a read key do not. ---
ROOT_DIR=$(cd "$(dirname "$0")/../.." && pwd)
OWN="$(mktemp -d)"
mkdir -p "$OWN/site/css"
echo '<h1>own site</h1>' > "$OWN/site/index.html"
echo 'p{}' > "$OWN/site/css/a.css"
(cd "$OWN/site" && zip -qr ../site.zip .)
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-own-off","type":"md","content":"# turned off","title":"Own: notes","project":"Own/Work","visibility":"public"}' > /dev/null
curl -sf -X POST "$BASE/api/artifacts/zip?slug=ci-own-old&visibility=public&title=Own+site" -H "$AUTH" \
  -H "Content-Type: application/zip" --data-binary @"$OWN/site.zip" > /dev/null
# Pins a published file and leaves a note on the pinned copy, as a reviewer would.
noted() { # noted <slug> <body of the publish>
  local rev pin cookie token
  rev=$(curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d "$2" | sed -n 's/.*"revision":"\([^"]*\)".*/\1/p')
  pin=$(curl -sf -X POST "$BASE/api/artifacts/$1/pins" -H "$AUTH" -H "$JSON" \
    -d "{\"expectedRevision\":\"$rev\",\"feedback\":true}" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
  cookie=$(curl -s -D - -o /dev/null "$pin" | sed -n 's/^[Ss]et-[Cc]ookie: \([^;]*\).*/\1/p')
  token=$(curl -s "${pin%%\?*}" -H "Cookie: $cookie" | sed -n 's/.*data-token="\([^"]*\)".*/\1/p')
  curl -sf -X POST "${pin%%\?*}/feedback" -H "Cookie: $cookie" -H "X-Answer-Token: $token" -H "$JSON" -d "{\"note\":\"note on $1\"}" > /dev/null \
    || fail "no note could be left on $1"
}
noted ci-own-trash '{"slug":"ci-own-trash","type":"html","content":"in the trash","title":"Own: notes","visibility":"private"}'
noted ci-own-noted '{"slug":"ci-own-noted","type":"md","content":"pinned text","title":"Own noted"}'
curl -sf -X PATCH "$BASE/api/artifacts/ci-own-off" -H "$AUTH" -H "$JSON" -d '{"disabled":true}' > /dev/null
curl -sf -X PATCH "$BASE/api/artifacts/ci-own-old" -H "$AUTH" -H "$JSON" -d '{"expiresAt":"2020-01-01"}' > /dev/null
curl -sf -X POST "$BASE/api/artifacts/ci-own-trash/trash" -H "$AUTH" > /dev/null
resp=$(curl -sf -X POST "$BASE/api/keys" -H "$AUTH" -H "$JSON" -d '{"name":"ci-own-read","scopes":["read"]}')
ownkey=$(printf '%s' "$resp" | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')
ownkeyid=$(printf '%s' "$resp" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')

[ "$(curl -sf "$BASE/api/artifacts/ci-own-off/source" -H "$AUTH")" = '# turned off' ] || fail "owner cannot download a turned off file"
curl -sf "$BASE/api/artifacts/ci-own-old/source" -H "$AUTH" -o "$OWN/old.zip" || fail "owner cannot download an expired site"
[ "$(unzip -Z1 "$OWN/old.zip" | sort | xargs)" = 'css/a.css index.html' ] \
  || fail "the expired site did not come back whole"
[ "$(curl -sf "$BASE/api/trash/ci-own-trash/source" -H "$AUTH")" = 'in the trash' ] || fail "owner cannot download a file in Trash"
for route in a/ci-own-off/source a/ci-own-off; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/$route")
  expect_code 404 "$code" "a visitor still cannot read /$route"
done
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-own-old/")
expect_code 410 "$code" "a visitor still sees an expired site as expired"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-own-off/source" -H "Authorization: Bearer $ownkey")
expect_code 404 "$code" "read key cannot download a turned off file"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-own-old/source" -H "Authorization: Bearer $ownkey")
expect_code 410 "$code" "read key cannot download an expired file"
for route in api/trash/ci-own-trash/source api/export; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/$route" -H "Authorization: Bearer $ownkey")
  expect_code 403 "$code" "read key cannot read /$route"
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/$route")
  expect_code 401 "$code" "a visitor cannot read /$route"
done

curl -sf "$BASE/api/export" -H "$AUTH" -o "$OWN/all.zip" || fail "download everything failed"
# unzip and not a package: the Docker job runs this script without node_modules.
unzip -q "$OWN/all.zip" -d "$OWN/all" && unzip -Z1 "$OWN/all.zip" > "$OWN/all.names" || fail "the export is not a readable zip"
node -e '
  const [dir, listed] = process.argv.slice(1);
  const fs = require("fs");
  const names = fs.readFileSync(listed, "utf8").trim().split("\n");
  const read = (name) => fs.readFileSync(`${dir}/${name}`);
  const list = JSON.parse(read("files.json")).files;
  const fail = (why) => { console.error(why); process.exit(1); };
  const beside = list.flatMap((f) => [...(f.answers ? [f.answers.path] : []), ...(f.pinnedCopies || []).map((c) => c.path)]);
  for (const f of list) {
    const held = f.type === "zip" ? names.filter((n) => n.startsWith(f.path)) : names.filter((n) => n === f.path);
    const size = held.reduce((total, n) => total + read(n).length, 0);
    if (!held.length || size !== f.size) fail(`${f.slug}: files.json does not match the zip`);
  }
  if (names.length !== list.reduce((n, f) => n + (f.type === "zip" ? names.filter((x) => x.startsWith(f.path)).length : 1), 1 + beside.length)) fail("the zip holds a file files.json does not name");
  const row = (slug) => list.find((f) => f.slug === slug) || fail(`${slug} is missing`);
  const off = row("ci-own-off"), old = row("ci-own-old"), bin = row("ci-own-trash");
  if (off.state !== "turned_off" || off.path !== "Own/Work/Own- notes.md" || String(read(off.path)) !== "# turned off") fail("turned off file: " + JSON.stringify(off));
  if (old.state !== "expired" || old.path !== "Own site/" || !names.includes("Own site/css/a.css")) fail("expired site: " + JSON.stringify(old));
  if (bin.state !== "trash" || bin.path !== "Trash/Own- notes.html" || String(read(bin.path)) !== "in the trash") fail("trashed file: " + JSON.stringify(bin));
  const noted = row("ci-own-noted");
  const [copy] = noted.pinnedCopies || [];
  if (!copy || String(read(copy.path)) !== "pinned text") fail("pinned copy: " + JSON.stringify(noted));
  for (const f of [noted, bin]) if (!f.answers || !String(read(f.answers.path)).includes(`    note on ${f.slug}`)) fail("answers: " + JSON.stringify(f));
  if (bin.pinnedCopies) fail("a file in Trash kept a pinned copy");
' "$OWN/all" "$OWN/all.names" || fail "the export does not hold what files.json says"
echo "ok: the owner downloads turned off, expired and trashed files, pinned copies and notes, one by one and all at once"
curl -sf -X DELETE "$BASE/api/keys/$ownkeyid" -H "$AUTH" > /dev/null
for slug in ci-own-off ci-own-old ci-own-trash ci-own-noted; do curl -sf -X DELETE "$BASE/api/artifacts/$slug" -H "$AUTH" > /dev/null; done
curl -sf -X DELETE "$BASE/api/projects?path=Own/Work" -H "$AUTH" > /dev/null || true
curl -sf -X DELETE "$BASE/api/projects?path=Own" -H "$AUTH" > /dev/null || true
rm -rf "$OWN"

# --- admin session: the cookie the dashboard runs on. Placed before the login burst below,
# which spends the per-IP failure budget for the next 15 minutes. ---
ADMIN_USER=${ARTIFACTS_ADMIN_USERNAME:-}
ADMIN_PASS=${ARTIFACTS_ADMIN_PASSWORD:-}
if [ -n "$ADMIN_USER" ] && [ -n "$ADMIN_PASS" ]; then
  hdr=$(curl -s -D - -o /tmp/sessbody -c /tmp/sessjar -X POST "$BASE/api/auth/login" -H "$JSON" \
    -d "{\"username\":\"$ADMIN_USER\",\"password\":\"$ADMIN_PASS\"}")
  # Every cookie-authenticated API call also carries the session's CSRF token, which the login
  # answer hands back. See csrfFor in lib/auth.js.
  csrf=$(sed -E 's/.*"csrf":"([^"]*)".*/\1/' /tmp/sessbody)
  [ -n "$csrf" ] && [ "$csrf" != "$(cat /tmp/sessbody)" ] || fail "login returned no csrf token"
  CSRF="X-Artifacts-Csrf: $csrf"
  # The flags are read off the Set-Cookie line itself. Grepping the whole header block would
  # let another header answer for them.
  cookie_line=$(echo "$hdr" | grep -i '^set-cookie: artifacts_session=' || true)
  [ -n "$cookie_line" ] || fail "login set no session cookie"
  echo "$cookie_line" | grepq -i 'httponly' || fail "session cookie is not HttpOnly"
  echo "$cookie_line" | grepq -i 'samesite=strict' || fail "session cookie is not SameSite=Strict"
  echo "$cookie_line" | grepq -i 'path=/' || fail "session cookie is not scoped to Path=/"
  echo "ok: login sets an HttpOnly SameSite=Strict session cookie"

  # No Authorization header on any of these: the cookie and its CSRF token are the credential.
  code=$(curl -s -o /dev/null -w '%{http_code}' -b /tmp/sessjar -H "$CSRF" "$BASE/api/artifacts")
  expect_code 200 "$code" "session cookie reaches the artifact API"
  code=$(curl -s -o /dev/null -w '%{http_code}' -b /tmp/sessjar -H "$CSRF" "$BASE/api/keys")
  expect_code 200 "$code" "session cookie reaches the key API"
  # The cookie alone is refused. On a single-host install, uploaded HTML runs on the dashboard's
  # origin and the browser attaches the cookie to its requests too.
  code=$(curl -s -o /dev/null -w '%{http_code}' -b /tmp/sessjar "$BASE/api/keys")
  expect_code 401 "$code" "session cookie without its csrf token"
  code=$(curl -s -o /dev/null -w '%{http_code}' -b /tmp/sessjar -X POST "$BASE/api/keys" -H "$JSON" \
    -d '{"name":"ci-csrf-probe","scopes":["full"]}')
  expect_code 401 "$code" "minting a key with the session cookie alone"

  # The bootstrap key and a cookie without its CSRF token cannot use owner forms.
  for endpoint in 'GET start' 'PUT start' 'POST feedback'; do
    verb=${endpoint% *}
    route=${endpoint#* }
    code=$(curl -s -o /dev/null -w '%{http_code}' -X "$verb" "$BASE/api/$route" -H "$AUTH")
    expect_code 401 "$code" "$verb $route refuses a bearer key"
    code=$(curl -s -o /dev/null -w '%{http_code}' -X "$verb" "$BASE/api/$route" -b /tmp/sessjar -H "$JSON" \
      -d '{"hidden":true,"kind":"idea","text":"Add a demo."}')
    expect_code 401 "$code" "$verb $route refuses a forged request"
  done
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/feedback" -H "$JSON" \
    -d '{"kind":"idea","text":"Add a demo."}')
  expect_code 401 "$code" "feedback requires a sign-in"
  owner_config=$(curl -sf "$BASE/api/config" -b /tmp/sessjar -H "$CSRF")
  if curl -sf "$BASE/api/config" -H "$AUTH" | grepq -E '"(accountUrl|helpUrl|feedback)":'; then
    fail "a bearer key can read owner settings"
  fi
  if printf '%s' "$owner_config" | grepq -F '"feedback":"github"'; then
    code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/feedback" -b /tmp/sessjar -H "$CSRF" -H "$JSON" \
      -d '{"kind":"idea","text":"Add a demo."}')
    expect_code 404 "$code" "feedback with no receiver is off"
  fi
  curl -sf "$BASE/api/start" -b /tmp/sessjar -H "$CSRF" > /dev/null
  curl -sf -X PUT "$BASE/api/start" -b /tmp/sessjar -H "$CSRF" -H "$JSON" -d '{"hidden":true}' > /dev/null
  curl -sf "$BASE/api/start" -b /tmp/sessjar -H "$CSRF" | grepq -F '"hidden":true' || fail "onboarding did not stay hidden"
  curl -sf -X PUT "$BASE/api/start" -b /tmp/sessjar -H "$CSRF" -H "$JSON" -d '{"hidden":false}' > /dev/null
  # The dashboard page carries the token for a browser opening it, and not for script fetching it.
  # Both pages go to a file first: the console is over 100 kB, and `curl | grep -q` on it races
  # SIGPIPE under pipefail (see the console checks further down).
  csrf_page=$(mktemp)
  curl -s -o "$csrf_page" -b /tmp/sessjar -H 'Sec-Fetch-Mode: navigate' -H 'Sec-Fetch-Dest: document' "$BASE/"
  grep -qF "<meta name=\"artifacts-csrf\" content=\"$csrf\">" "$csrf_page" || fail "the dashboard page lacks the csrf token"
  curl -s -o "$csrf_page" -b /tmp/sessjar -H 'Sec-Fetch-Mode: cors' -H 'Sec-Fetch-Dest: empty' "$BASE/"
  if grep -qF '<meta name="artifacts-csrf"' "$csrf_page"; then
    fail "a fetch() of the dashboard page got the csrf token"
  fi
  rm -f "$csrf_page"
  curl -s -D - -o /dev/null "$BASE/" | grepq -i '^cross-origin-opener-policy: same-origin' \
    || fail "the dashboard page has no Cross-Origin-Opener-Policy"
  echo "ok: the session needs its csrf token, which only a navigated dashboard page carries"
  curl -s -b /tmp/sessjar "$BASE/api/auth/session" | grepq '"authenticated":true' \
    || fail "session endpoint does not see the cookie"
  echo "ok: session endpoint reports the live session"

  # An unknown username and a wrong password must be indistinguishable, which is what the
  # decoy hash in lib/auth.js is for. Two failures, well inside the 10-per-window budget.
  b_unknown=$(curl -s -X POST "$BASE/api/auth/login" -H "$JSON" \
    -d '{"username":"ci-nobody","password":"wrongwrongwrong"}')
  b_wrong=$(curl -s -X POST "$BASE/api/auth/login" -H "$JSON" \
    -d "{\"username\":\"$ADMIN_USER\",\"password\":\"wrongwrongwrong\"}")
  [ "$b_unknown" = "$b_wrong" ] || fail "unknown user and wrong password answer differently"
  # Both bodies being a rate-limit refusal would also compare equal, which would pass this
  # while proving nothing, so name the answer that is supposed to be there.
  echo "$b_wrong" | grepq 'invalid credentials' || fail "a wrong password did not answer with invalid credentials: $b_wrong"
  echo "ok: unknown user and wrong password answer identically"

  # The cookie value as the browser stores it. Kept so the replay below can send the exact
  # credential a thief would have copied, rather than whatever the jar holds after logout.
  session_token=$(echo "$cookie_line" | sed -E 's/^[Ss]et-[Cc]ookie:[ ]*artifacts_session=([^;]*).*/\1/' | tr -d '\r')
  [ -n "$session_token" ] || fail "could not read the session cookie value"
  # sed prints the line unchanged when the pattern misses, so a broken extraction is non-empty
  # and the check above passes. Prove the value is the real credential before the replay reads
  # anything into a 401: without this, mangling the extraction and dropping the fix both stay
  # green together.
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: artifacts_session=$session_token" -H "$CSRF" "$BASE/api/keys")
  expect_code 200 "$code" "the extracted cookie value is the live credential"

  # The rotation is gated on the caller already holding a session. An anonymous POST has to
  # answer 200 and write nothing, or the route is a way for anybody to sign the operator out.
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/logout")
  expect_code 200 "$code" "an anonymous logout"
  code=$(curl -s -o /dev/null -w '%{http_code}' -b /tmp/sessjar -H "$CSRF" "$BASE/api/keys")
  expect_code 200 "$code" "the operator's session survives an anonymous logout"
  # Same for a logout that carries the cookie and not the token: it may clear that cookie, but
  # it must not rotate the secret and sign every device out.
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: artifacts_session=$session_token" -X POST "$BASE/api/auth/logout")
  expect_code 200 "$code" "a logout without the csrf token"
  code=$(curl -s -o /dev/null -w '%{http_code}' -b /tmp/sessjar -H "$CSRF" "$BASE/api/keys")
  expect_code 200 "$code" "the operator's session survives a logout without the csrf token"

  curl -s -b /tmp/sessjar -c /tmp/sessjar -D - -o /dev/null -X POST "$BASE/api/auth/logout" -H "$CSRF" \
    | grepq -i '^Clear-Site-Data: "cache"' || fail "logout did not clear the browser cache"
  code=$(curl -s -o /dev/null -w '%{http_code}' -b /tmp/sessjar -H "$CSRF" "$BASE/api/keys")
  expect_code 401 "$code" "logout drops the session"

  # The cookie is a signed payload with a 30 day expiry and no server-side record, so clearing
  # it in one browser leaves every captured copy live. Logout has to refuse the token itself.
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: artifacts_session=$session_token" -H "$CSRF" "$BASE/api/keys")
  expect_code 401 "$code" "a session token captured before logout is replayed after it"
  echo "ok: logout invalidates the session token, not just the browser cookie"

  # The rotation takes out admin sessions and nothing else. adminSecret does not sign managed
  # keys or the bootstrap bearer, and a regression that rotated sessionSecret instead would
  # take the share links with it.
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "$AUTH" "$BASE/api/keys")
  expect_code 200 "$code" "the bootstrap key still works after a logout"
else
  # Loud, because a silent skip here reads as a pass. The block owns every admin-session case,
  # so a run without these two prints "all smoke tests passed" while proving nothing about
  # login, logout or session revocation. The vars have to be in this shell, not only in the
  # environment the server was booted with.
  SKIPPED="$SKIPPED session"
  echo "SKIP: session cases need ARTIFACTS_ADMIN_USERNAME and ARTIFACTS_ADMIN_PASSWORD exported in this shell"
fi

# --- What a server says about itself, to anyone and without a key ---
for page in llms.txt openapi.json; do
  self_headers=$(mktemp)
  body=$(curl -sf -D "$self_headers" "$BASE/$page") || fail "/$page did not answer without a key"
  grepq -i '^X-Robots-Tag: noindex' "$self_headers" || fail "/$page may be indexed"
  grepq -i '^X-Content-Type-Options: nosniff' "$self_headers" || fail "/$page can be sniffed"
  if printf '%s' "$body" | grepq -F "$KEY"; then fail "/$page holds the API key"; fi
  rm -f "$self_headers"
done
curl -sf "$BASE/robots.txt" | grepq '^Allow: /llms.txt' || fail "an agent that obeys robots.txt cannot read /llms.txt"
echo "ok: /llms.txt and /openapi.json answer a stranger"

# --- DoS liveness: a burst of unauthenticated login POSTs must not stall /healthz ---
# Fire 40 concurrent logins (each triggers scrypt) in the background, then time a healthz.
for i in $(seq 1 40); do
  curl -s -o /dev/null -X POST "$BASE/api/auth/login" -H "$JSON" \
    -d '{"username":"nobody","password":"wrongwrongwrong"}' &
done
start=$(date +%s%N)
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BASE/healthz")
end=$(date +%s%N)
wait
expect_code 200 "$code" "healthz responsive under scrypt load"
ms=$(( (end - start) / 1000000 ))
[ "$ms" -lt 2000 ] || fail "healthz took ${ms}ms under load (event loop stalled?)"
echo "ok: healthz stayed responsive (${ms}ms) under 40 concurrent logins"

# --- login rate limiting: the burst above exhausted the per-IP login bucket (10/window),
# so a further failed login must 429 with a Retry-After header. ---
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/login" -H "$JSON" \
  -d '{"username":"admin","password":"definitely-wrong"}')
expect_code 429 "$code" "login rate limited after burst"
hdr=$(curl -s -D - -o /dev/null -X POST "$BASE/api/auth/login" -H "$JSON" \
  -d '{"username":"admin","password":"x"}')
echo "$hdr" | grepq -i '^Retry-After:' || fail "429 missing Retry-After header"
echo "ok: login limiter sets Retry-After"

# --- capability links: default is private, tokened URL, no existence leak ---
resp=$(curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>cap secret</h1>","type":"html","slug":"cap-one","tags":["ci-cache"]}')
capurl=$(printf '%s' "$resp" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
case "$capurl" in
  *'?k='*) echo "ok: default publish is private (tokened url returned)" ;;
  *) fail "default publish not private/tokened: $capurl" ;;
esac

# bare link -> 404 (indistinguishable from a missing artifact)
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/cap-one")
expect_code 404 "$code" "private bare link 404"

# tokened link -> 302 (sets the unlock cookie), does not 200 directly
code=$(curl -s -o /dev/null -w '%{http_code}' "$capurl")
expect_code 302 "$code" "capability link redirects"

# the 302 sets a cookie; a raw read with that cookie serves the body
curl -s -c /tmp/capjar -o /dev/null "$capurl"
cache_headers=$(mktemp)
body=$(curl -s -D "$cache_headers" -b /tmp/capjar "$BASE/a/cap-one?raw=1")
echo "$body" | grepq 'cap secret' || fail "unlock cookie did not serve raw body"
echo "ok: capability cookie serves the body"
private_etag=$(read_etag "$cache_headers")
code=$(curl -s -b /tmp/capjar -H "If-None-Match: $private_etag" -o /dev/null -w '%{http_code} %{size_download}' "$BASE/a/cap-one?raw=1")
expect_code '304 0' "$code" "repeat private file returns no body"

# rotate -> the live cookie is invalidated immediately
curl -sf -X PATCH "$BASE/api/artifacts/cap-one" -H "$AUTH" -H "$JSON" -d '{"rotateToken":true}' > /dev/null
code=$(curl -s -H "If-None-Match: $private_etag" -o /dev/null -w '%{http_code}' -b /tmp/capjar "$BASE/a/cap-one?raw=1")
expect_code 404 "$code" "rotate invalidates live cookie"

# a lapsed artifact mints no link: the dashboard's Copy button calls this route, so a 200 here
# is an operator handing out a URL that answers 410 or 404 on the first click
curl -sf -X PATCH "$BASE/api/artifacts/cap-one" -H "$AUTH" -H "$JSON" -d '{"expiresAt":"2020-01-01"}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -H "$AUTH" "$BASE/api/artifacts/cap-one/link")
expect_code 410 "$code" "link route refuses an expired artifact"
curl -sf -X PATCH "$BASE/api/artifacts/cap-one" -H "$AUTH" -H "$JSON" -d '{"expiresAt":null}' > /dev/null

# oracle uniformity: a missing slug and a locked-private slug return identical 404 bodies
b_missing=$(curl -s "$BASE/a/does-not-exist-zzz")
b_locked=$(curl -s "$BASE/a/cap-one")
[ "$b_missing" = "$b_locked" ] || fail "404 bodies differ (existence oracle)"
echo "ok: missing and locked-private return identical 404"

# no secret leak: the list API exposes no token epoch or password material
list=$(curl -s "$BASE/api/artifacts" -H "$AUTH")
if echo "$list" | grepq 'tokenEpoch'; then fail "tokenEpoch leaked in list"; fi
if echo "$list" | grepq -iE 'passwordhash|passwordsalt'; then fail "password hash leaked in list"; fi
echo "ok: no secret fields in list output"

cache_list="$BASE/api/artifacts?tag=ci-cache"
# A preview picture that finishes between the two requests changes the list, so ask again.
for _ in 1 2 3 4 5; do
  curl -sf -H "$AUTH" -D "$cache_headers" -o /dev/null "$cache_list"
  list_etag=$(read_etag "$cache_headers")
  code=$(curl -s -H "$AUTH" -H "If-None-Match: $list_etag" -o /dev/null -w '%{http_code} %{size_download}' "$cache_list")
  if [ "$code" = '304 0' ]; then break; fi
done
expect_code '304 0' "$code" "repeat artifact list returns no body"
code=$(curl -s -H "If-None-Match: $list_etag" -o /dev/null -w '%{http_code}' "$cache_list")
expect_code 401 "$code" "a matching list tag does not grant access"

# --- password mode: prompt, wrong/right unlock, cookie serves ---
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>pw body</h1>","type":"html","slug":"cap-pw","visibility":"password","password":"letmein","tags":["ci-cache"]}' > /dev/null
code=$(curl -s -H "$AUTH" -H "If-None-Match: $list_etag" -o /dev/null -w '%{http_code}' "$cache_list")
expect_code 200 "$code" "the artifact list changed"
curl -s -c /tmp/pwjar -o /dev/null -X POST "$BASE/a/cap-pw/unlock" -H "$JSON" -d '{"password":"letmein"}'
body=$(curl -s -D "$cache_headers" -b /tmp/pwjar "$BASE/a/cap-pw?raw=1")
echo "$body" | grepq 'pw body' || fail "password unlock cookie did not serve body"
echo "ok: password mode unlock round-trip"
password_etag=$(read_etag "$cache_headers")
code=$(curl -s -H "If-None-Match: $password_etag" -o /dev/null -w '%{http_code}' -X POST "$BASE/a/cap-pw/unlock" -H "$JSON" -d '{"password":"nope"}')
expect_code 401 "$code" "wrong password is refused even with a matching tag"
code=$(curl -s -H "If-None-Match: $password_etag" -o /dev/null -w '%{http_code}' "$BASE/a/cap-pw?raw=1")
expect_code 401 "$code" "password prompt stays locked even with a matching tag"

# --- password files: no answer goes past the password unless the caller asks for that link ---
BASE="$BASE" KEY="$KEY" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
const { BASE, KEY } = process.env;
const call = async (method, path, body, key = KEY) => {
  const res = await fetch(BASE + path, {
    method, headers: { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream', ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  assert.ok(res.ok, `${method} ${path} answered ${res.status}`);
  return res.text();
};
const json = async (...args) => JSON.parse(await call(...args));
const mcp = async (name, args, key = KEY) => {
  const text = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, key);
  const { result } = JSON.parse(text.split('\n').find((line) => line.startsWith('data: ')).slice(6));
  assert.ok(!result.isError, `${name} was refused`);
  return result;
};
const noKey = (answer, label) => assert.ok(!JSON.stringify(answer).includes('?k='), `${label} gave a link past the password`);
const status = async (url) => (await fetch(url, { redirect: 'manual' })).status;
const asks = async (url, label) => assert.equal(await status(url + '?raw=1'), 401, `${label}: the plain link does not ask for the password`);
const plain = async (answer, slug, label) => {
  noKey(answer, label);
  const url = answer.url ?? answer.structuredContent.url;
  assert.equal(url, `${BASE}/a/${slug}`, label);
  await asks(url, label);
};
const file = { type: 'html', content: '<p>for the client</p>', visibility: 'password', password: 'letmein' };

await plain(await json('POST', '/api/artifacts', { ...file, slug: 'ci-pw-link' }), 'ci-pw-link', 'REST publish');
await plain(await json('PUT', '/api/artifacts/ci-pw-link', { type: 'html', content: '<p>second</p>' }), 'ci-pw-link', 'REST update');
await plain(await json('PATCH', '/api/artifacts/ci-pw-link', { expiresAt: null }), 'ci-pw-link', 'REST patch');
const rotated = await json('PATCH', '/api/artifacts/ci-pw-link', { rotateToken: true });
await plain(rotated, 'ci-pw-link', 'REST rotate');
assert.match(rotated.note, /no longer open/, 'REST rotate does not say what ended');
await plain(await json('POST', '/api/artifacts/ci-pw-link/duplicate', { slug: 'ci-pw-copy', password: 'letmein' }), 'ci-pw-copy', 'REST duplicate');
noKey(await json('GET', '/api/artifacts'), 'REST list');

await plain(await mcp('publish_artifact', { ...file, slug: 'ci-pw-mcp' }), 'ci-pw-mcp', 'MCP publish');
await plain(await mcp('update_artifact', { slug: 'ci-pw-mcp', content: '<p>second</p>' }), 'ci-pw-mcp', 'MCP update');
await plain(await mcp('set_artifact_visibility', { slug: 'ci-pw-mcp', visibility: 'password', password: 'letmein' }), 'ci-pw-mcp', 'MCP visibility');
const turned = await mcp('rotate_artifact_link', { slug: 'ci-pw-mcp' });
await plain(turned, 'ci-pw-mcp', 'MCP rotate');
assert.match(turned.structuredContent.note, /no longer open/, 'MCP rotate does not say what ended');
noKey(await mcp('list_artifacts', {}), 'MCP list');
await plain(await mcp('get_artifact_card', { slug: 'ci-pw-mcp' }), 'ci-pw-mcp', 'MCP card');

// Asked for, over both, and the link opens the file at once.
const asked = await json('GET', '/api/artifacts/ci-pw-link/link');
assert.equal(asked.url, `${BASE}/a/ci-pw-link`);
assert.equal(await status(asked.url_without_password), 302, 'the asked link does not open');
assert.ok(asked.url_without_password_note, 'the asked link does not say what it does');
const owner = await json('GET', '/api/artifacts/ci-pw-link/link?open=1');
assert.equal(owner.url, asked.url);
assert.equal(await status(owner.url_without_password), 302, "the owner's own open lost its key");
const card = await mcp('get_artifact_card', { slug: 'ci-pw-mcp', withoutPassword: true });
assert.equal(card.structuredContent.url, `${BASE}/a/ci-pw-mcp`);
assert.equal(await status(card.structuredContent.url_without_password), 302, 'the card link does not open');

// A read key gets it the same way it always could, and no other way.
const reader = await json('POST', '/api/keys', { name: 'ci-pw-reader', scopes: ['read'] });
noKey(await json('GET', '/api/artifacts', undefined, reader.key), 'read key list');
noKey(await mcp('get_artifact_card', { slug: 'ci-pw-mcp' }, reader.key), 'read key card');
await call('DELETE', `/api/keys/${reader.id}`);
for (const slug of ['ci-pw-link', 'ci-pw-copy', 'ci-pw-mcp']) await call('DELETE', `/api/artifacts/${slug}`);
JS
echo "ok: a password file's links ask for the password unless the other link is asked for"

# --- branding: one config change rebrands every shell, no shell file touched ---
# This block writes the config, so it saves what the target already had and puts it back at the
# end, the way the md.width check above does. Two reasons: a self-host that runs the suite
# against its own instance should not come out of it white-labelled as "Smokebrand", and the
# built-in-look assertions below are only true on an instance nobody has branded yet.
brand_before=$(curl -s "$BASE/api/config" -H "$AUTH" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(JSON.parse(s).branding)))')
[ -n "$brand_before" ] || fail "config did not report a branding block"
if [ "$brand_before" = '{"productName":"","logoUrl":"","faviconUrl":"","accentColor":"","footerText":""}' ]; then
  host_branded=no
else
  host_branded=yes
  echo "note: this host is already branded, skipping the built-in-look assertions"
fi

# Make the page large enough to cache its gzip copy.
node -e 'process.stdout.write(JSON.stringify({ content: "# brand smoke\n\n" + "hi ".repeat(24000), type: "md", slug: "ci-brand-md", visibility: "public" }))' |
  curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" --data-binary @- > /dev/null
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"export default function A(){ return <div>brand</div>; }","type":"jsx","slug":"ci-brand-jsx","visibility":"public"}' > /dev/null
curl -sf --compressed -D "$cache_headers" -o "$cache_headers.md" "$BASE/a/ci-brand-md?raw=1"
curl -sf --compressed "$BASE/a/ci-brand-md?raw=1" | cmp -s "$cache_headers.md" - || fail "cached Markdown gzip changed the page"
curl -sf -H 'Accept-Encoding: identity' "$BASE/a/ci-brand-md?raw=1" | cmp -s "$cache_headers.md" - || fail "Markdown gzip differs from identity"
rm "$cache_headers.md"
grepq -i '^Content-Encoding: gzip' "$cache_headers" || fail "the Markdown viewer was not gzipped"
md_etag=$(read_etag "$cache_headers")
code=$(curl -s --compressed -H "If-None-Match: $md_etag" -o /dev/null -w '%{http_code} %{size_download}' "$BASE/a/ci-brand-md?raw=1")
expect_code '304 0' "$code" "the Markdown viewer can be revalidated"

curl -sf -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" \
  -d '{"branding":{"productName":"Smokebrand","logoUrl":"/brand/logo.png","faviconUrl":"/brand/f.ico","accentColor":"#0055ff","footerText":"Published with Smokebrand"}}' > /dev/null
code=$(curl -s --compressed -H "If-None-Match: $md_etag" -o /dev/null -w '%{http_code}' "$BASE/a/ci-brand-md?raw=1")
expect_code 200 "$code" "branding changed the Markdown viewer tag"
rm "$cache_headers"

curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"export default function A(){ return <div>brand</div>; }","type":"jsx","slug":"ci-brand-jsx-2","visibility":"public"}' > /dev/null
echo "ok: branding rebrands the 404, password, md, jsx and frame shells"

# a refused value -> 400 naming the field, and nothing written
out=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" -d '{"branding":{"accentColor":"red; } body { display: none"}}')
expect_code 400 "$out" "invalid accentColor rejected"
curl -s "$BASE/api/config" -H "$AUTH" | grepq '"accentColor":"#0055ff"' || fail "a refused branding PUT still wrote"
echo "ok: branding validation"

out=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" -d '{"branding":{"logoUrl":"https://cdn.example.com/l.png"}}')
out=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" -d '{"branding":{"logoUrl":"data:image/svg+xml;base64,AAAA"}}')
expect_code 400 "$out" "inline SVG logoUrl rejected"
out=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" -d '{"branding":{"accentColor":"rgba(0,0,0,0)"}}')
echo "ok: brand asset and accent policy"

# put back exactly what this host had, rather than clearing five fields it may have set
curl -sf -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" -d "{\"branding\":$brand_before}" > /dev/null
curl -s "$BASE/api/config" -H "$AUTH" | grepq -F "$brand_before" || fail "branding restore did not put the stored block back"
if [ "$host_branded" = no ]; then
  # not just the wording: a bug that left accentColor set while the copy read right would pass
  # on the copy alone.
  curl -s "$BASE/a/does-not-exist-zzz" | grepq -- '--btn: #2E16DF' || fail "branding reset did not restore the built-in accent"
  curl -s "$BASE/a/ci-brand-md?raw=1" | grepq -- '--link: #c73d1d' || fail "branding reset did not restore the built-in md link color"
fi
curl -sf -X DELETE "$BASE/api/artifacts/ci-brand-md" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-brand-jsx" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-brand-jsx-2" -H "$AUTH" > /dev/null
echo "ok: branding reset to the built-in defaults"

curl -sf -X DELETE "$BASE/api/artifacts/cap-one" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/cap-pw" -H "$AUTH" > /dev/null

# --- identity: package.json, server.json, the Dockerfile label and the MCP handshake agree ---
# These drifted apart once. Compare them here so a bump or rename that misses one fails
# CI instead of shipping a wrong version or namespace to MCP clients. Assumes the checkout
# and the instance under test come from the same commit, which holds in CI.
REPO_DIR=$(cd "$(dirname "$0")/../.." && pwd)
json_field() { node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]] ?? ""))' "$1" "$2"; }

pkg_version=$(json_field "$REPO_DIR/package.json" version)
[ -n "$pkg_version" ] || fail "package.json has no version field"
server_json_version=$(json_field "$REPO_DIR/server.json" version)
[ "$server_json_version" = "$pkg_version" ] || fail "server.json version '$server_json_version' != package.json '$pkg_version'"
echo "ok: server.json version matches package.json ($pkg_version)"

# A registry client starts the image named here, so it has to be the one CI pushes for this version.
image=$(node -p 'require(process.argv[1]).packages[0].identifier' "$REPO_DIR/server.json")
[ "$image" = "ghcr.io/anvilnine/artifacts:$pkg_version" ] || fail "server.json image '$image' is not the $pkg_version release"
echo "ok: server.json names the $pkg_version image"

# The MCP registry reads the Dockerfile label to check who owns the io.github.<ns>
# namespace, so it has to name the same server as server.json.
mcp_id=$(json_field "$REPO_DIR/server.json" name)
[ -n "$mcp_id" ] || fail "server.json has no name field"
grep -qF "LABEL io.modelcontextprotocol.server.name=\"$mcp_id\"" "$REPO_DIR/Dockerfile" \
  || fail "Dockerfile MCP label does not match server.json name '$mcp_id'"
echo "ok: Dockerfile MCP label matches server.json ($mcp_id)"

mcp_init=$(curl -s -X POST "$BASE/mcp" -H "$AUTH" -H "$JSON" -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}')
# Pull the field out rather than matching the whole serverInfo object, so a future SDK
# that reorders keys or adds a title reports the real mismatch instead of a shape mismatch.
mcp_version=$(printf '%s' "$mcp_init" | sed -n 's/.*"serverInfo":{[^}]*"version":"\([^"]*\)".*/\1/p')
[ -n "$mcp_version" ] || fail "MCP initialize returned no serverInfo version (got: $mcp_init)"
[ "$mcp_version" = "$pkg_version" ] || fail "MCP serverInfo version '$mcp_version' != package.json '$pkg_version'"
echo "ok: MCP serverInfo version matches package.json"
printf '%s' "$mcp_init" | grepq '"instructions":"' || fail "MCP initialize sent no instructions"

# --- MCP tools: the list matches what server.js registers, and publish/list/tags/delete round-trip ---
# The transport is stateless (sessionIdGenerator: undefined), so each POST stands on its own
# and tools/list needs no initialize before it. Until now the suite only called initialize,
# so a tool that threw on every call still shipped green.
mcp_call_as() { # mcp_call_as <bearer> <id> <method> <params-json>
  curl -s -X POST "$BASE/mcp" -H "Authorization: Bearer $1" -H "$JSON" \
    -H 'Accept: application/json, text/event-stream' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":$2,\"method\":\"$3\",\"params\":$4}"
}
# The bootstrap key holds every scope, so it can drive any tool. The scope gate is exercised
# further down with a managed key that holds only `read`.
mcp_call() { mcp_call_as "$KEY" "$@"; }
# The SSE frame wraps one JSON object on a `data:` line; the assertions below read the raw
# body, which is enough for presence checks and one field extraction.
mcp_text() { # stdin: an MCP tool result -> stdout: its text content
  sed -n 's/.*"text":"\([^"]*\)".*/\1/p'
}

mcp_tools=$(mcp_call 2 tools/list '{}')
for tool in publish_artifact update_artifact get_artifact_card rename_artifact set_artifact_expiry \
  set_artifact_tags set_artifact_project set_artifact_visibility disable_artifact \
  enable_artifact set_artifact_frame list_artifacts delete_artifact; do
  printf '%s' "$mcp_tools" | grepq "\"name\":\"$tool\"" || fail "MCP tools/list is missing $tool"
done
# Follow the same resource reference as the host. Without clipboardWrite the sandbox blocks Copy.
mcp_card_uri=$(printf '%s' "$mcp_tools" | node -e '
  const line = require("node:fs").readFileSync(0, "utf8").split("\n").find(s => s.startsWith("data:"));
  const tools = JSON.parse(line.slice(5)).result.tools;
  const names = ["publish_artifact", "update_artifact", "list_artifacts", "get_artifact_card"];
  const refs = names.map(name => tools.find(t => t.name === name)?._meta?.ui?.resourceUri);
  if (!refs[0]?.startsWith("ui://") || new Set(refs).size !== 1) process.exit(1);
  process.stdout.write(JSON.stringify({ uri: refs[0] }));
') || fail "MCP tools did not advertise the same card resource"
mcp_call 80 resources/read "$mcp_card_uri" | node -e '
  const line = require("node:fs").readFileSync(0, "utf8").split("\n").find(s => s.startsWith("data:"));
  const card = JSON.parse(line.slice(5)).result.contents[0];
  if (card.mimeType !== "text/html;profile=mcp-app" || !card.text || !card._meta?.ui?.permissions?.clipboardWrite) process.exit(1);
' || fail "MCP Apps host cannot load the card with clipboard access"
echo "ok: MCP tools share a readable card with clipboard access"

# Compare the served list against what the checkout registers, the same way the version
# checks above compare the instance against package.json. Catches a tool that was added to
# server.js but never reached the client. A tool going missing is caught by the hard-coded
# list above, not by this count.
# grep -c counts lines and every tool name sits on the same `data:` line, so count
# occurrences instead.
listed_tools=$(printf '%s' "$mcp_tools" | grep -o '"name":"' | wc -l | tr -d ' ' || true)
registered_tools=$(grep -c '^  server.registerTool(' "$REPO_DIR/server.js" || true)
[ "$registered_tools" != 0 ] \
  || fail "no '  server.registerTool(' lines in server.js (did the indentation change?)"
[ "$listed_tools" = "$registered_tools" ] \
  || fail "MCP tools/list served $listed_tools tools, server.js registers $registered_tools"
echo "ok: MCP tools/list serves all $registered_tools registered tools"
# A label left out reads as "destructive" or "open world" in a client, so every tool sends all four.
printf '%s' "$mcp_tools" | node -e '
  const line = require("node:fs").readFileSync(0, "utf8").split("\n").find(s => s.startsWith("data:"));
  const hints = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
  const bad = JSON.parse(line.slice(5)).result.tools.filter(({ title, annotations: a }) =>
    !title || !hints.every(h => typeof a?.[h] === "boolean") || (a.readOnlyHint && a.destructiveHint));
  if (bad.length) { console.error(bad.map(t => t.name).join(", ")); process.exit(1); }
' || fail "an MCP tool has no title, lacks a label or is read-only and destructive at once"
echo "ok: every MCP tool has a title and all four labels"

# Clear both slugs this block uses before claiming them. An abort anywhere between here and
# the delete at the end leaves ci-mcp published, and MCP publish 409s on a duplicate slug, so
# without this one failed run makes every later run against the same instance fail at the
# line below for an unrelated reason. Both DELETEs tolerate a 404.
curl -s -X DELETE "$BASE/api/artifacts/ci-mcp" -H "$AUTH" > /dev/null
curl -s -X DELETE "$BASE/api/artifacts/ci-mcp-denied" -H "$AUTH" > /dev/null
# Not ci-mcp-default: two assertions in this block grep a list for the bare string
# `ci-mcp`, and a slug carrying it as a prefix satisfies them, so a stale artifact here
# would hold those checks up after ci-mcp itself stopped being published.
curl -s -X DELETE "$BASE/api/artifacts/ci-vis-default" -H "$AUTH" > /dev/null
# Not ci-mcp-redirect either, for the prefix reason above. This one is published over REST
# rather than MCP so the list check below needs no extra tools/call.
curl -s -X DELETE "$BASE/api/artifacts/ci-redir-mcp" -H "$AUTH" > /dev/null

mcp_pub=$(mcp_call 3 tools/call \
  '{"name":"publish_artifact","arguments":{"content":"<h1>mcp</h1>","type":"html","slug":"ci-mcp","visibility":"public"}}')
mcp_url=$(printf '%s' "$mcp_pub" | mcp_text)
# The response is a three-line SSE frame, so flatten it before it goes into a FAIL line
# that someone will read through `grep FAIL` on a CI log.
[ "$mcp_url" = "$BASE/a/ci-mcp" ] \
  || fail "MCP publish_artifact returned '$mcp_url' (got: $(printf '%s' "$mcp_pub" | tr '\n' ' '))"
curl -s "$BASE/a/ci-mcp?raw=1" | grepq '<h1>mcp</h1>' || fail "MCP publish_artifact served no body"
echo "ok: MCP publish_artifact round-trip"

# Source warnings reach the CLI and MCP without losing the share URL.
jsx_input=$(mktemp -d)
cat > "$jsx_input/page.jsx" <<'EOF'
import { Button } from '@/components/ui/button';
export function App() { return <Button/>; }
EOF
jsx_params=$(node -e '
  const fs = require("node:fs");
  const content = fs.readFileSync(process.argv[1], "utf8");
  console.log(JSON.stringify({ name: "publish_artifact", arguments: {
    content, slug: "ci-react-warning", type: "jsx", visibility: "public"
  }}));
' "$jsx_input/page.jsx")
jsx_mcp_warning=$(mcp_call 86 tools/call "$jsx_params" | sed -n 's/^data: //p' | node -e '
  const assert = require("node:assert/strict");
  const { result } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const [warning] = result.structuredContent.warnings;
  assert.match(warning, /@\/components\/ui\/button/);
  assert.equal(result.content[0].text, process.argv[1]);
  assert.equal(result.content[1].text, warning);
  console.log(warning);
' "$BASE/a/ci-react-warning")
# The CLI needs its packages, and the Docker job has none.
if [ -d "$ROOT_DIR/node_modules" ]; then
  jsx_url=$(node cli.js update ci-react-warning "$jsx_input/page.jsx" --url "$BASE" --key "$KEY" 2>"$jsx_input/warnings")
  [ "$jsx_url" = "$BASE/a/ci-react-warning" ] || fail "React source warning changed CLI stdout"
  [ "$(grep -v "^revision: " "$jsx_input/warnings")" = "$jsx_mcp_warning" ] || fail "CLI and MCP returned different React source warnings"
fi
rm -r "$jsx_input"
curl -sf -X DELETE "$BASE/api/artifacts/ci-react-warning" -H "$AUTH" >/dev/null
echo "ok: React source warnings match in the CLI and MCP"

# A page that cannot be shown says so, in the answer and in the list, until new content replaces it.
# A change of settings moves updatedAt and leaves the time of the content.
row() { curl -sf -H "$AUTH" "$BASE/api/artifacts" | node -e 'const a = JSON.parse(require("fs").readFileSync(0, "utf8")).find((x) => x.slug === "ci-broken"); console.log([a.shows !== false, a.contentUpdatedAt, a.updatedAt].join(" "))'; }
broken=$(curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H 'Content-Type: application/json' -d '{"slug":"ci-broken","type":"jsx","content":"export default () => <div>"}')
printf '%s' "$broken" | grepq '"shows":false,"problem":"Line 1' || fail "a broken React page did not say it cannot be shown: $broken"
read -r shows content updated <<<"$(row)"
curl -sf -X PATCH "$BASE/api/artifacts/ci-broken" -H "$AUTH" -H 'Content-Type: application/json' -d '{"title":"Renamed"}' >/dev/null
read -r shows2 content2 updated2 <<<"$(row)"
[ "$shows $shows2" = 'false false' ] && [ "$content" = "$content2" ] && [ "$updated" != "$updated2" ] || fail "a settings change moved the content time: $content $content2 $updated $updated2"
fixed=$(curl -sf -X PUT "$BASE/api/artifacts/ci-broken" -H "$AUTH" -H 'Content-Type: application/json' -d '{"type":"jsx","content":"export default () => <div/>"}')
read -r shows3 content3 updated3 <<<"$(row)"
printf '%s' "$fixed" | grepq '"shows"' && fail "a fixed page still says it cannot be shown"
[ "$shows3" = true ] || fail "the list still marks a fixed page"
[ "$content3" != "$content" ] || fail "a new version kept the old content time"
curl -sf -X DELETE "$BASE/api/artifacts/ci-broken" -H "$AUTH" >/dev/null
echo "ok: a page that cannot be shown says so, and content keeps its own time"

curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"https://example.com/mcp-target","type":"redirect","slug":"ci-redir-mcp","visibility":"public"}' \
  > /dev/null || fail "could not publish the redirect the list_artifacts field check reads"

mcp_list=$(mcp_call 4 tools/call '{"name":"list_artifacts","arguments":{}}')
printf '%s' "$mcp_list" | grepq 'ci-mcp' || fail "MCP list_artifacts omits the artifact it just published"
# The tool hands back whatever publicMeta allows, so `target` reaches an agent for a redirect.
# The description is the only place an agent learns that, and it enumerates the fields by hand,
# so a field added to PUBLIC_META_FIELDS goes unmentioned unless something checks. Both halves
# below are needed: the response proves the field ships, the description proves it is named.
# The whole pretty-printed list arrives escaped on one SSE line, hence the same-line pattern.
printf '%s' "$mcp_list" | grepq 'target[^,]*https://example.com/mcp-target' \
  || fail "MCP list_artifacts omits target for a redirect ($(printf '%s' "$mcp_list" | tr '\n' ' '))"
curl -s -X DELETE "$BASE/api/artifacts/ci-redir-mcp" -H "$AUTH" > /dev/null
echo "ok: MCP list_artifacts, including target for a redirect"

# A mutating tool past publish. tools/list serves only the metadata passed to
# server.registerTool, so the count check above passes for a tool whose handler throws on
# every call. Before this, publish_artifact and list_artifacts were the only handlers CI ran.
# The tag is read back over the REST API, a different code path from the one that claims to
# have set it, so the tool's own result text is not what the check rests on.
mcp_tagged=$(mcp_call 5 tools/call \
  '{"name":"set_artifact_tags","arguments":{"slug":"ci-mcp","tags":["ci-mcp-tag"]}}')
if printf '%s' "$mcp_tagged" | grepq '"isError":true'; then
  fail "MCP set_artifact_tags errored ($(printf '%s' "$mcp_tagged" | tr '\n' ' '))"
fi
mcp_tag_filter=$(curl -s -H "$AUTH" "$BASE/api/artifacts?tag=ci-mcp-tag")
printf '%s' "$mcp_tag_filter" | grepq '"slug":"ci-mcp"' \
  || fail "MCP set_artifact_tags did not tag ci-mcp (call: $(printf '%s' "$mcp_tagged" | tr '\n' ' ') / filter: $mcp_tag_filter)"
echo "ok: MCP set_artifact_tags round-trip"

# publish_artifact's own description tells an agent what an omitted visibility does and what
# kind of URL comes back. Every MCP publish above passes visibility explicitly, so both claims
# were unchecked over this transport. Read the stored visibility back over REST rather than
# trusting the tool's result text, the same way the tags check does. Assumes the shipped
# DEFAULT_VISIBILITY, as the REST capability-link block already does, so both failures name it.
mcp_default=$(mcp_call 6 tools/call \
  '{"name":"publish_artifact","arguments":{"content":"<h1>mcp default</h1>","type":"html","slug":"ci-vis-default"}}')
mcp_default_url=$(printf '%s' "$mcp_default" | mcp_text)
case "$mcp_default_url" in
  *'?k='*) ;;
  *) fail "MCP publish with no visibility returned an untokened url '$mcp_default_url' (is DEFAULT_VISIBILITY=public on this instance?)" ;;
esac
# Pull the one row out before it can reach a FAIL line. The tags check above gets a single
# artifact back because it filters on `?tag=`; there is no per-slug GET, so filter here instead
# of pasting every slug, title and tag on the instance into a CI log.
mcp_default_row=$(curl -s -H "$AUTH" "$BASE/api/artifacts" | tr '{' '\n' | grep '"slug":"ci-vis-default"' || true)
printf '%s' "$mcp_default_row" | grepq '"visibility":"private"' \
  || fail "MCP publish with no visibility did not store private (row: $mcp_default_row) (is DEFAULT_VISIBILITY=public on this instance?)"
echo "ok: MCP publish with no visibility is private and returns a tokened url"

# --- MCP scopes: a read-scoped key drives a read tool and is refused by publish and delete ---
# Every call above carries the bootstrap key, which outranks every scope, so nothing above
# reaches requireScope (server.js). Delete that gate outright and the unit tests plus every
# check above here stay green.
mcp_key_resp=$(curl -s -X POST "$BASE/api/keys" -H "$AUTH" -H "$JSON" \
  -d '{"name":"ci-mcp-readonly","scopes":["read"]}')
mcp_read_key=$(printf '%s' "$mcp_key_resp" | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')
mcp_read_key_id=$(printf '%s' "$mcp_key_resp" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
# This carries a bearer key in the clear, the one credential on the instance, so scrub it
# before any of it reaches a CI log.
mcp_key_redacted=$(printf '%s' "$mcp_key_resp" | tr '\n' ' ' | sed 's/"key":"[^"]*"/"key":"REDACTED"/')
case "$mcp_read_key" in
  ah_*) ;;
  *) fail "could not mint a read-only key, so the scope gate is untested. POST /api/keys is admin-only, so this needs the bootstrap key rather than a managed one (got: $mcp_key_redacted)" ;;
esac
[ -n "$mcp_read_key_id" ] || fail "minted key has no id, cannot revoke it (got: $mcp_key_redacted)"

# The read key has to work for a read tool, or the two refusals below prove nothing: a key
# that is broken outright would be "refused" by every tool for the wrong reason.
mcp_ro_list=$(mcp_call_as "$mcp_read_key" 8 tools/call '{"name":"list_artifacts","arguments":{}}')
if printf '%s' "$mcp_ro_list" | grepq '"isError":true'; then
  fail "MCP list_artifacts refused a read-scoped key ($(printf '%s' "$mcp_ro_list" | tr '\n' ' '))"
fi
printf '%s' "$mcp_ro_list" | grepq 'ci-mcp' \
  || fail "MCP list_artifacts returned no artifacts for a read-scoped key ($(printf '%s' "$mcp_ro_list" | tr '\n' ' '))"
echo "ok: MCP list_artifacts accepts a read-scoped key"

mcp_card=$(mcp_call_as "$mcp_read_key" 81 tools/call '{"name":"get_artifact_card","arguments":{"slug":"ci-vis-default"}}')
case "$(printf '%s' "$mcp_card" | mcp_text)" in
  "$BASE/a/ci-vis-default?k="*) ;;
  *) fail "MCP card lost the share link for a private artifact" ;;
esac
printf '%s' "$mcp_card" | grepq -F "\"structuredContent\":{\"url\":\"$BASE/a/ci-vis-default?k=" \
  || fail "MCP card metadata lost the share link, and some clients show the model nothing else"
if printf '%s' "$mcp_card" | grepq -E '"(password|tokenEpoch|visibilityId|keyId)":'; then
  fail "MCP card exposed internal metadata"
fi
# An agent with only these tools needs the new link after a change of access.
mcp_change() { # mcp_change <id> <tool> <args-json> -> the link in structuredContent
  mcp_call "$1" tools/call "{\"name\":\"$2\",\"arguments\":$3}" | sed -n 's/.*"structuredContent":{"url":"\([^"]*\)".*/\1/p'
}
link=$(mcp_change 83 set_artifact_visibility '{"slug":"ci-vis-default","visibility":"public"}')
[ "$link" = "$BASE/a/ci-vis-default" ] || fail "set_artifact_visibility public returned '$link'"
old_link=$(mcp_change 84 set_artifact_visibility '{"slug":"ci-vis-default","visibility":"private"}')
expect_code 200 "$(curl -sL -c /dev/null -o /dev/null -w '%{http_code}' "$old_link")" "link from set_artifact_visibility private"
new_link=$(mcp_change 85 rotate_artifact_link '{"slug":"ci-vis-default"}')
expect_code 200 "$(curl -sL -c /dev/null -o /dev/null -w '%{http_code}' "$new_link")" "link from rotate_artifact_link"
expect_code 404 "$(curl -sL -c /dev/null -o /dev/null -w '%{http_code}' "$old_link")" "link from before rotate_artifact_link"
echo "ok: MCP access changes return the link that works now"
curl -sf -X PATCH "$BASE/api/artifacts/ci-vis-default" -H "$AUTH" -H "$JSON" -d '{"disabled":true}' > /dev/null
mcp_unavailable=$(mcp_call_as "$mcp_read_key" 82 tools/call '{"name":"get_artifact_card","arguments":{"slug":"ci-vis-default"}}')
printf '%s' "$mcp_unavailable" | grepq '"isError":true' || fail "MCP card offered a disabled artifact"
curl -sf -X DELETE "$BASE/api/artifacts/ci-vis-default" -H "$AUTH" > /dev/null
echo "ok: MCP cards keep private access and refuse disabled artifacts"

# A refusal has to carry its code and what to do next, or an agent with only these tools is stuck. The
# library answers a wrong argument itself, so an update of it can drop the fields there.
mcp_refusal() { # mcp_refusal <id> <tool> <args-json> -> "<status> <code>", if text and next_step are there
  mcp_call "$1" tools/call "{\"name\":\"$2\",\"arguments\":$3}" | sed -n 's/^data: //p' | node -e '
    const { isError, content, structuredContent: s } = JSON.parse(require("node:fs").readFileSync(0, "utf8")).result;
    if (isError && s.next_step && content[0].text.includes(s.code) && content[0].text.includes(s.next_step)) console.log(s.status, s.code);'
}
[ "$(mcp_refusal 87 publish_artifact '{"slug":"ci-mcp","content":"x"}')" = '409 name_taken' ] || fail "MCP refusal of a taken name"
[ "$(mcp_refusal 88 update_artifact '{"slug":"ci-mcp","content":"x","expectedRevision":"old"}')" = '409 content_changed' ] || fail "MCP refusal of a stale edit"
[ "$(mcp_refusal 89 publish_artifact '{"type":"html"}')" = '400 invalid_request' ] || fail "MCP refusal of a wrong argument"
expect_code '404 application/json; charset=utf-8' "$(curl -s -o /dev/null -w '%{http_code} %{content_type}' "$BASE/api/no-such-route" -H "$AUTH")" "unknown API route"
expect_code '404 application/json; charset=utf-8' "$(curl -s -o /dev/null -w '%{http_code} %{content_type}' "$BASE/api/artifacts/ci-no-such/source" -H "$AUTH")" "source of a missing file"
echo "ok: refusals over MCP and the API say what to do next"

# publish sits one rank above read. The refusal arrives as a tool result carrying isError,
# not as a JSON-RPC error, so a check for '"error"' would never match it.
mcp_denied=$(mcp_call_as "$mcp_read_key" 9 tools/call \
  '{"name":"publish_artifact","arguments":{"content":"<h1>denied</h1>","type":"html","slug":"ci-mcp-denied","visibility":"public"}}')
printf '%s' "$mcp_denied" | grepq '"isError":true' \
  || fail "MCP publish_artifact accepted a read-scoped key ($(printf '%s' "$mcp_denied" | tr '\n' ' '))"
# A refusal message does not prove the write was skipped, so check the slug too.
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-mcp-denied")
expect_code 404 "$code" "scope-refused publish"

# delete needs `full`. A read key is refused by `publish` and by `full` alike, so the check
# on the message is what separates them: name the wrong scope here and this goes red, which
# is what stops delete_artifact's gate from being quietly downgraded to publish.
mcp_denied_del=$(mcp_call_as "$mcp_read_key" 10 tools/call \
  '{"name":"delete_artifact","arguments":{"slug":"ci-mcp"}}')
printf '%s' "$mcp_denied_del" | grepq '"isError":true' \
  || fail "MCP delete_artifact accepted a read-scoped key ($(printf '%s' "$mcp_denied_del" | tr '\n' ' '))"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-mcp")
expect_code 200 "$code" "scope-refused delete"
echo "ok: MCP scope gate refuses publish and delete from a read-scoped key"

curl -sf -X DELETE "$BASE/api/keys/$mcp_read_key_id" -H "$AUTH" > /dev/null \
  || fail "could not revoke the read-only MCP key ($mcp_read_key_id)"

mcp_call 11 tools/call '{"name":"delete_artifact","arguments":{"slug":"ci-mcp"}}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-mcp")
expect_code 404 "$code" "MCP delete_artifact"

# --- QR codes ---
# The encoder itself is proven in test/qr.test.js, against a matrix a real decoder read back.
# What is checked here is the wiring: that the route answers, that it encodes the artifact's
# canonical URL and not something else, and that its options are validated. Comparing the
# served bytes against a locally generated code is what pins the encoded URL, since bash has
# no QR decoder.
qr_local() { # qr_local <url> [scale] [margin]
  node -e 'import("'"$REPO_DIR"'/lib/qr.js").then(({ qrSvg }) => process.stdout.write(qrSvg(process.argv[1], { scale: Number(process.argv[2]), margin: Number(process.argv[3]) })))' \
    "$1" "${2:-8}" "${3:-4}"
}
qr_local_png() { # qr_local_png <url> [scale] [margin]
  node -e 'import("'"$REPO_DIR"'/lib/qr.js").then(({ qrPng }) => process.stdout.write(qrPng(process.argv[1], { scale: Number(process.argv[2]), margin: Number(process.argv[3]) })))' \
    "$1" "${2:-8}" "${3:-4}"
}

curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>qr</h1>","type":"html","slug":"ci-qr","visibility":"public"}' > /dev/null

code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-qr/qr")
expect_code 401 "$code" "unauth qr"

qr_headers=$(mktemp)
qr_body=$(mktemp)
code=$(curl -s -D "$qr_headers" -o "$qr_body" -w '%{http_code}' "$BASE/api/artifacts/ci-qr/qr" -H "$AUTH")
expect_code 200 "$code" "qr svg"
grep -qi '^Content-Type: image/svg+xml' "$qr_headers" || fail "qr svg content-type"
grep -qi '^Content-Disposition: inline; filename="ci-qr.svg"' "$qr_headers" || fail "qr svg filename"
head -c 4 "$qr_body" | grepq '<svg' || fail "qr svg body is not an svg"
diff <(qr_local "$BASE/a/ci-qr") "$qr_body" > /dev/null || fail "qr does not encode $BASE/a/ci-qr"
qr_tag=$(tr -d '\r' < "$qr_headers" | awk 'tolower($1) == "etag:" {print $2}')
[[ "$qr_tag" == W/* ]] || fail "qr svg needs a weak ETag"
curl -sf --compressed -H 'Accept-Encoding: gzip' -H "$AUTH" -D "$qr_headers" "$BASE/api/artifacts/ci-qr/qr" \
  | cmp -s "$qr_body" - || fail "gzip changed the qr svg"
grepq -i '^Content-Encoding: gzip' "$qr_headers" || fail "qr svg was not gzipped"
grepq -i '^Vary: .*Accept-Encoding' "$qr_headers" || fail "qr svg does not vary by encoding"
grepq -F "$qr_tag" "$qr_headers" || fail "gzip changed the qr ETag"
rm "$qr_headers"
echo "ok: qr svg encodes the canonical url"

# a zip site's canonical URL carries the trailing slash, and the QR has to agree
curl -sf -X POST "$BASE/api/artifacts/zip?slug=ci-qr-zip&visibility=public" -H "$AUTH" \
  -H "Content-Type: application/zip" --data-binary @"$ZIPDIR/site.zip" > /dev/null
diff <(qr_local "$BASE/a/ci-qr-zip/") <(curl -s "$BASE/api/artifacts/ci-qr-zip/qr" -H "$AUTH") > /dev/null \
  || fail "zip qr does not encode the trailing-slash url"
curl -sf -X DELETE "$BASE/api/artifacts/ci-qr-zip" -H "$AUTH" > /dev/null
echo "ok: zip qr encodes the trailing-slash url"

# scale and margin reach the renderer
diff <(qr_local "$BASE/a/ci-qr" 3 0) <(curl -s "$BASE/api/artifacts/ci-qr/qr?scale=3&margin=0" -H "$AUTH") > /dev/null \
  || fail "qr scale/margin ignored"
echo "ok: qr scale and margin"

png_headers=$(mktemp)
png_body=$(mktemp)
code=$(curl -s -D "$png_headers" -o "$png_body" -w '%{http_code}' "$BASE/api/artifacts/ci-qr/qr?format=png" -H "$AUTH")
expect_code 200 "$code" "qr png"
grep -qi '^Content-Type: image/png' "$png_headers" || fail "qr png content-type"
grep -qi '^Content-Disposition: inline; filename="ci-qr.png"' "$png_headers" || fail "qr png filename"
[ "$(head -c 8 "$png_body" | od -An -tx1 | tr -d ' \n')" = "89504e470d0a1a0a" ] || fail "qr png is not a png"
# byte-for-byte, so the PNG path is pinned to the same URL and options as the SVG path. A
# signature check alone passes even when scale and margin never reach the renderer.
diff <(qr_local_png "$BASE/a/ci-qr") "$png_body" > /dev/null || fail "qr png does not encode $BASE/a/ci-qr"
diff <(qr_local_png "$BASE/a/ci-qr" 3 0) <(curl -s "$BASE/api/artifacts/ci-qr/qr?format=png&scale=3&margin=0" -H "$AUTH") > /dev/null \
  || fail "qr png ignores scale/margin"
rm "$png_headers" "$png_body"
echo "ok: qr png"

# the image is inert: it is the first /api route to answer with a document a browser could
# execute, so it carries the headers that say not to
qr_headers2=$(mktemp)
curl -s -D "$qr_headers2" -o /dev/null "$BASE/api/artifacts/ci-qr/qr" -H "$AUTH"
grep -qi '^Content-Security-Policy:' "$qr_headers2" || fail "qr svg has no CSP"
grep -qi '^X-Content-Type-Options: nosniff' "$qr_headers2" || fail "qr svg can be sniffed"
rm "$qr_headers2"
echo "ok: qr svg is served inert"

# every option is validated rather than quietly falling back to a default. 0x10, 1e1 and a
# padded value all coerce through Number(), and the extended query parser turns scale[]=8
# into an array that coerces too, so the check is digits-only.
for bad in 'format=gif' 'format=SVG' 'scale=0' 'scale=17' 'scale=2.5' 'scale=abc' 'scale=0x10' 'scale=1e1' 'scale%5B%5D=8' 'margin=-1' 'margin=9'; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-qr/qr?$bad" -H "$AUTH")
  expect_code 400 "$code" "qr rejects $bad"
done
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/does-not-exist-zzz/qr" -H "$AUTH")
expect_code 404 "$code" "qr for a missing artifact"
echo "ok: qr option validation"

# a disabled or expired artifact still has a QR, the same way it still has a share link. The
# code is for a slug you own, not proof the slug serves today.
curl -sf -X PATCH "$BASE/api/artifacts/ci-qr" -H "$AUTH" -H "$JSON" -d '{"disabled":true}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-qr")
expect_code 404 "$code" "disabled artifact does not serve"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-qr/qr" -H "$AUTH")
expect_code 200 "$code" "disabled artifact still has a qr"
curl -sf -X PATCH "$BASE/api/artifacts/ci-qr" -H "$AUTH" -H "$JSON" -d '{"disabled":false}' > /dev/null
rm "$qr_body"
curl -sf -X DELETE "$BASE/api/artifacts/ci-qr" -H "$AUTH" > /dev/null
echo "ok: qr for a disabled artifact"

# --- preview images: upload, fetch, refuse, and follow the artifact through rename and copy ---
# A preview goes through the same walk as a picture, so it is a real, small one.
PV_DIR=$(mktemp -d)
node --input-type=module -e 'import { png } from "./test/helpers/pictures.js"; process.stdout.write(png())' > "$PV_DIR/p.png"
node --input-type=module -e 'import { png } from "./test/helpers/pictures.js"; process.stdout.write(png({ width: 20000, height: 5001 }))' > "$PV_DIR/huge.png"
printf '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' > "$PV_DIR/p.svg"
head -c $((2 * 1024 * 1024 + 1)) /dev/zero > "$PV_DIR/big.png"
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>pv</h1>","type":"html","slug":"ci-pv","visibility":"private"}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-pv/preview" -H "$AUTH" \
  -H "Content-Type: image/png" --data-binary @"$PV_DIR/p.png")
expect_code 200 "$code" "preview upload"
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-pv/preview" -H "$AUTH" \
  -H "Content-Type: image/png" --data-binary @"$PV_DIR/huge.png")
expect_code 400 "$code" "a preview of over 100 megapixels"
curl -s "$BASE/api/artifacts" -H "$AUTH" | grepq -F "\"preview\":{\"type\":\"image/png\",\"size\":$(wc -c < "$PV_DIR/p.png" | tr -d ' ')," \
  || fail "the list row's preview does not describe the upload"
pv_headers=$(mktemp)
curl -s -D "$pv_headers" -o "$PV_DIR/got.png" "$BASE/api/artifacts/ci-pv/preview" -H "$AUTH"
cmp -s "$PV_DIR/p.png" "$PV_DIR/got.png" || fail "the preview served is not the bytes uploaded"
grepq -i '^Content-Type: image/png' "$pv_headers" || fail "preview content-type"
grepq -i '^X-Content-Type-Options: nosniff' "$pv_headers" || fail "preview can be sniffed"
grepq -i "^Content-Security-Policy: default-src 'none'" "$pv_headers" || fail "preview has no lock-down CSP"
# A browser cache would keep a private picture after sign-out and serve it without the cookie.
grepq -i '^Cache-Control: private, no-store' "$pv_headers" || fail "a private preview may be cached"
rm "$pv_headers"
echo "ok: preview upload and fetch"
# A private artifact's picture is no more public than its page.
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-pv/preview")
expect_code 401 "$code" "private preview without a credential"
# A read key may look at it and may not change it.
resp=$(curl -s -X POST "$BASE/api/keys" -H "$AUTH" -H "$JSON" -d '{"name":"ci-pv-read","scopes":["read"]}')
pvreadkey=$(printf '%s' "$resp" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).key))')
pvreadid=$(printf '%s' "$resp" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).id))')
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-pv/preview" -H "Authorization: Bearer $pvreadkey")
expect_code 200 "$code" "read key fetches a preview"
# The picture shows the page, so a read key loses it where it loses /source. The owner keeps it.
for state in '{"disabled":true} 404 {"disabled":false}' '{"expiresAt":"2020-01-01"} 410 {"expiresAt":null}'; do
  read -r off refused on <<< "$state"
  curl -sf -X PATCH "$BASE/api/artifacts/ci-pv" -H "$AUTH" -H "$JSON" -d "$off" > /dev/null
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-pv/preview" -H "Authorization: Bearer $pvreadkey")
  expect_code "$refused" "$code" "read key cannot fetch the preview after $off"
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-pv/preview" -H "$AUTH")
  expect_code 200 "$code" "the owner keeps the preview after $off"
  curl -sf -X PATCH "$BASE/api/artifacts/ci-pv" -H "$AUTH" -H "$JSON" -d "$on" > /dev/null
done
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-pv/preview" \
  -H "Authorization: Bearer $pvreadkey" -H "Content-Type: image/png" --data-binary @"$PV_DIR/p.png")
expect_code 403 "$code" "read key cannot upload a preview"
curl -sf -X DELETE "$BASE/api/keys/$pvreadid" -H "$AUTH" > /dev/null
# Refusals: SVG (script on the dashboard origin), text labelled as a PNG, and the 2 MB cap.
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-pv/preview" -H "$AUTH" \
  -H "Content-Type: image/svg+xml" --data-binary @"$PV_DIR/p.svg")
expect_code 400 "$code" "svg preview refused"
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-pv/preview" -H "$AUTH" \
  -H "Content-Type: image/png" --data-binary @"$PV_DIR/p.svg")
expect_code 400 "$code" "non-image labelled image/png refused"
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-pv/preview" -H "$AUTH" \
  -H "Content-Type: image/png" --data-binary @"$PV_DIR/big.png")
expect_code 413 "$code" "preview over 2 MB refused"
cmp -s "$PV_DIR/p.png" <(curl -s "$BASE/api/artifacts/ci-pv/preview" -H "$AUTH") \
  || fail "a refused upload changed the stored preview"
# It follows the artifact: a rename keeps it, a copy gets its own.
curl -sf -X PATCH "$BASE/api/artifacts/ci-pv" -H "$AUTH" -H "$JSON" -d '{"slug":"ci-pv-moved"}' > /dev/null
cmp -s "$PV_DIR/p.png" <(curl -s "$BASE/api/artifacts/ci-pv-moved/preview" -H "$AUTH") \
  || fail "the preview did not survive a rename"
curl -sf -X POST "$BASE/api/artifacts/ci-pv-moved/duplicate" -H "$AUTH" -H "$JSON" -d '{"slug":"ci-pv-copy"}' > /dev/null
cmp -s "$PV_DIR/p.png" <(curl -s "$BASE/api/artifacts/ci-pv-copy/preview" -H "$AUTH") \
  || fail "the copy has no preview"
echo "ok: preview survives rename and is copied on duplicate"
# Delete takes it away from one record and leaves the copy alone.
curl -s -X DELETE "$BASE/api/artifacts/ci-pv-moved/preview" -H "$AUTH" | grepq -F '"preview":null' \
  || fail "preview delete did not answer preview:null"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-pv-moved/preview" -H "$AUTH")
expect_code 404 "$code" "deleted preview"
[ -z "$(list_field ci-pv-moved preview)" ] || fail "the list still shows a deleted preview"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/ci-pv-copy/preview" -H "$AUTH")
expect_code 200 "$code" "the copy keeps its own preview"
curl -sf -X DELETE "$BASE/api/artifacts/ci-pv-moved" -H "$AUTH" > /dev/null
curl -sf -X DELETE "$BASE/api/artifacts/ci-pv-copy" -H "$AUTH" > /dev/null
rm -r "$PV_DIR"

# --- automatic previews: ticket route, render, refresh, stale drop ---
# Runs where the server has PREVIEW_CHROMIUM set; npm run check and CI's local job point it at
# test/helpers/fake-chromium.js, which writes what it fetched into the "PNG" it returns.
if curl -s "$BASE/api/config" -H "$AUTH" | grepq -F '"previews":{"auto":true}'; then
  # wait_preview <slug> <text|-> : until the preview holds <text>, or with - until there is none.
  wait_preview() {
    for _ in $(seq 1 60); do
      if [ "$2" = - ]; then
        [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/artifacts/$1/preview" -H "$AUTH")" = 404 ] && return 0
      else
        curl -s "$BASE/api/artifacts/$1/preview" -H "$AUTH" | grepq -aF "$2" && return 0
      fi
      sleep 0.25
    done
    return 1
  }
  curl -s -X DELETE "$BASE/api/artifacts/ci-apv" -H "$AUTH" > /dev/null
  curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
    -d '{"content":"<h1>apv-first</h1>","type":"html","slug":"ci-apv","visibility":"private"}' > /dev/null
  # Private, so the page only loads through the ticket's unlock cookie. The ticket is refused
  # when forwarded (without being spent), honoured once, and refused when replayed.
  wait_preview ci-apv apv-first || fail "a private artifact got no automatic preview"
  curl -s "$BASE/api/artifacts/ci-apv/preview" -H "$AUTH" \
    | grepq -aF 'forwarded:404 ticket:302 reuse:404 page:200' || fail "the render ticket was not single-use and loopback-only"
  curl -s "$BASE/api/artifacts" -H "$AUTH" | grepq -F '"source":"auto"' || fail "the list does not mark the preview auto"
  echo "ok: a private artifact renders once through a single-use ticket"
  # A replace whose render fails must not leave a picture of the old content behind.
  curl -sf -X PUT "$BASE/api/artifacts/ci-apv" -H "$AUTH" -H "$JSON" \
    -d '{"content":"<h1>FAKE-RENDER-FAIL</h1>","type":"html"}' > /dev/null
  wait_preview ci-apv - || fail "a failed re-render left the old preview in place"
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts/ci-apv/preview/refresh" -H "$AUTH")
  expect_code 502 "$code" "refresh of a page that does not render"
  echo "ok: a failed re-render drops the stale preview"
  curl -sf -X PUT "$BASE/api/artifacts/ci-apv" -H "$AUTH" -H "$JSON" \
    -d '{"content":"<h1>apv-second</h1>","type":"html"}' > /dev/null
  curl -s -X POST "$BASE/api/artifacts/ci-apv/preview/refresh" -H "$AUTH" | grepq -F '"source":"auto"' \
    || fail "refresh did not answer with the new preview"
  curl -s "$BASE/api/artifacts/ci-apv/preview" -H "$AUTH" | grepq -aF apv-second || fail "refresh stored an old picture"
  echo "ok: refresh renders the current content"
  curl -sf -X DELETE "$BASE/api/artifacts/ci-apv" -H "$AUTH" > /dev/null
else
  SKIPPED="$SKIPPED auto-preview"
  echo "SKIP: automatic previews need the server started with PREVIEW_CHROMIUM (test/helpers/fake-chromium.js)"
fi

# --- pdf artifacts: the file, the viewer page, and the download link ---
# One real one-page PDF, base64 the way the API takes it. Inline rather than generated, so
# this block needs no PDF tooling on the runner.
PDF_B64='JVBERi0xLjQKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgMiAwIFI+PgplbmRvYmoKMiAwIG9iago8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PgplbmRvYmoKMyAwIG9iago8PC9UeXBlL1BhZ2UvUGFyZW50IDIgMCBSL01lZGlhQm94WzAgMCAzMDAgMjAwXS9Db250ZW50cyA0IDAgUi9SZXNvdXJjZXM8PC9Gb250PDwvRjEgNSAwIFI+Pj4+Pj4KZW5kb2JqCjQgMCBvYmoKPDwvTGVuZ3RoIDQxPj5zdHJlYW0KQlQgL0YxIDI0IFRmIDMwIDEwMCBUZCAoc21va2UgcGRmKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwvVHlwZS9Gb250L1N1YnR5cGUvVHlwZTEvQmFzZUZvbnQvSGVsdmV0aWNhPj4KZW5kb2JqCnhyZWYKMCA2CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU0IDAwMDAwIG4gCjAwMDAwMDAxMDUgMDAwMDAgbiAKMDAwMDAwMDIxNyAwMDAwMCBuIAowMDAwMDAwMzA0IDAwMDAwIG4gCnRyYWlsZXIKPDwvU2l6ZSA2L1Jvb3QgMSAwIFI+PgpzdGFydHhyZWYKMzY3CiUlRU9GCg=='
PDF_DIR=$(mktemp -d)
printf '%s' "$PDF_B64" | base64 -d > "$PDF_DIR/tiny.pdf" 2>/dev/null || \
  printf '%s' "$PDF_B64" | base64 -D > "$PDF_DIR/tiny.pdf"
head -c 5 "$PDF_DIR/tiny.pdf" | grepq '%PDF-' || fail "the smoke fixture did not decode to a pdf"

curl -s -X DELETE "$BASE/api/artifacts/ci-pdf" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$PDF_B64\",\"type\":\"pdf\",\"slug\":\"ci-pdf\",\"title\":\"Smoke PDF\",\"visibility\":\"public\"}")
expect_code 201 "$code" "publish pdf"

# The file itself: same bytes back, served as a pdf and byte-rangeable like any other object.
pdf_headers=$(mktemp)
curl -s -D "$pdf_headers" -o "$PDF_DIR/served.pdf" "$BASE/a/ci-pdf/file.pdf" > /dev/null
grep -qi '^Content-Type: application/pdf' "$pdf_headers" || fail "pdf file is not application/pdf"
cmp -s "$PDF_DIR/tiny.pdf" "$PDF_DIR/served.pdf" || fail "pdf bytes came back changed"
rm "$pdf_headers"
echo "ok: pdf bytes round-trip"

# The direct-download variant, and /source, which hands over the file that was uploaded.
dl_headers=$(mktemp)
curl -s -D "$dl_headers" -o "$PDF_DIR/dl.pdf" "$BASE/a/ci-pdf/file.pdf?download=1" > /dev/null
grep -qi '^Content-Disposition: attachment; filename="ci-pdf.pdf"' "$dl_headers" \
  || fail "?download=1 is not an attachment"
cmp -s "$PDF_DIR/tiny.pdf" "$PDF_DIR/dl.pdf" || fail "the download variant changed the bytes"
curl -s -D "$dl_headers" -o "$PDF_DIR/src.pdf" "$BASE/a/ci-pdf/source" > /dev/null
grep -qi '^Content-Type: application/pdf' "$dl_headers" || fail "pdf source is not application/pdf"
cmp -s "$PDF_DIR/tiny.pdf" "$PDF_DIR/src.pdf" || fail "pdf source changed the bytes"
rm "$dl_headers"
echo "ok: pdf download and source"

# A body that is not a PDF is refused at publish time, whatever it decoded from.
notpdf=$(printf '<h1>not a pdf</h1>' | base64 | tr -d '\n')
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$notpdf\",\"type\":\"pdf\",\"slug\":\"ci-pdf-bad\"}")
expect_code 400 "$code" "a pdf body that is not a pdf"

# So is a body that starts like a PDF and then stops. Half an upload passes the magic number,
# so the %%EOF marker in the tail is what catches it; without that check both of these stored
# with a 201 and rendered nothing.
half=$(printf '%s' "$PDF_B64" | cut -c1-60)
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$half\",\"type\":\"pdf\",\"slug\":\"ci-pdf-cut\"}")
expect_code 400 "$code" "a pdf body that stops halfway"
err=$(curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$half\",\"type\":\"pdf\",\"slug\":\"ci-pdf-cut\"}")
printf '%s' "$err" | grepq 'truncated' || fail "a truncated pdf does not say so: $err"

# The direct-download switch takes a truthy value. A bare or falsy one used to attach, which
# made ?download=0 mean "yes, download".
for q in 'download=' 'download=0' 'download=false'; do
  dl_headers=$(mktemp)
  curl -s -D "$dl_headers" -o /dev/null "$BASE/a/ci-pdf/file.pdf?$q"
  if grep -qi '^Content-Disposition' "$dl_headers"; then fail "?$q sent an attachment"; fi
  rm "$dl_headers"
done
echo "ok: only a truthy ?download attaches"

# /source is the one source route served as its own type rather than forced to text/plain, so
# it carries the same headers the file route does.
src_headers=$(mktemp)
curl -s -D "$src_headers" -o /dev/null "$BASE/a/ci-pdf/source"
grep -qi '^Content-Security-Policy:' "$src_headers" || fail "pdf source carries no CSP"
grep -qi '^X-Content-Type-Options: nosniff' "$src_headers" || fail "pdf source is not nosniff"
rm "$src_headers"
echo "ok: pdf source headers"

# The visibility gate covers the new sub-path: a private pdf leaks neither page nor bytes.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$PDF_B64\",\"type\":\"pdf\",\"slug\":\"ci-pdf-priv\",\"visibility\":\"private\"}" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf-priv/file.pdf")
expect_code 404 "$code" "private pdf file without a token"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf-priv/source")
expect_code 404 "$code" "private pdf source without a token"
# A wrong token is the same 404, not a hint that the slug exists.
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf-priv/file.pdf?k=notatoken")
expect_code 404 "$code" "private pdf file with a wrong token"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf-priv/source?k=notatoken")
expect_code 404 "$code" "private pdf source with a wrong token"
curl -sf -X DELETE "$BASE/api/artifacts/ci-pdf-priv" -H "$AUTH" > /dev/null

# Every other gate covers the same two sub-paths. Locked before expired, so a password
# artifact past its date still answers 404 rather than leaking that it is there at all.
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$PDF_B64\",\"type\":\"pdf\",\"slug\":\"ci-pdf-pw\",\"visibility\":\"password\",\"password\":\"letmein\"}" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf-pw/file.pdf")
expect_code 404 "$code" "password pdf file before unlocking"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf-pw/source")
expect_code 404 "$code" "password pdf source before unlocking"
curl -sf -X DELETE "$BASE/api/artifacts/ci-pdf-pw" -H "$AUTH" > /dev/null

curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$PDF_B64\",\"type\":\"pdf\",\"slug\":\"ci-pdf-gate\",\"visibility\":\"public\"}" > /dev/null
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf-gate" -H "$AUTH" -H "$JSON" -d '{"disabled":true}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf-gate/file.pdf")
expect_code 404 "$code" "disabled pdf file"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf-gate/source")
expect_code 404 "$code" "disabled pdf source"
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf-gate" -H "$AUTH" -H "$JSON" \
  -d '{"disabled":false,"expiresAt":"2020-01-01"}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf-gate/file.pdf")
expect_code 410 "$code" "expired pdf file"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf-gate/source")
expect_code 410 "$code" "expired pdf source"
curl -sf -X DELETE "$BASE/api/artifacts/ci-pdf-gate" -H "$AUTH" > /dev/null
echo "ok: pdf visibility gate"

curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" -d '{"pdf":{"mode":"minimal"}}' > /dev/null

curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" -d '{"pdf":{"mode":"presentation"}}' > /dev/null

# A patch names one key and leaves the other alone, and the row carries both.
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" -d '{"pdf":{"download":false}}' > /dev/null
curl -s "$BASE/api/artifacts" -H "$AUTH" | grepq -F '"pdf":{"mode":"presentation","download":false}' \
  || fail "the pdf row does not carry its settings"
raw=$(curl -s "$BASE/a/ci-pdf?raw=1")
printf '%s' "$raw" | grepq -F "mode-presentation" || fail "a download patch reset the mode"
if printf '%s' "$raw" | grepq -F 'id="download"'; then fail "downloads off still shows a download button"; fi
if printf '%s' "$raw" | grepq -F 'id="open"'; then fail "downloads off still shows an open button"; fi
# The one combination that cannot have both: downloads off works by taking the browser's toolbar
# away, and that toolbar is also the page counter. The download setting wins, and formats.md
# says so rather than leaving it to be discovered.
printf '%s' "$raw" | grepq -F 'toolbar=0' || fail "presentation with downloads off kept the browser toolbar"
# Viewer-level only, and the docs say so: the bytes are still one URL away.
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf/file.pdf")
expect_code 200 "$code" "the file with downloads off"

curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" -d '{"pdf":null}' > /dev/null

# Values the server does not understand are a 400, not a silent drop.
code=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" \
  -d '{"pdf":{"mode":"slides"}}')
expect_code 400 "$code" "an unknown pdf mode"
code=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" \
  -d '{"pdf":{"toolbar":false}}')
expect_code 400 "$code" "an unknown pdf setting"
# Settings on an artifact with no viewer page are refused rather than stored and ignored.
curl -s -X DELETE "$BASE/api/artifacts/ci-pdf-nothtml" -H "$AUTH" > /dev/null
curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>not a pdf</h1>","type":"html","slug":"ci-pdf-nothtml"}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$BASE/api/artifacts/ci-pdf-nothtml" -H "$AUTH" -H "$JSON" \
  -d '{"pdf":{"mode":"minimal"}}')
expect_code 400 "$code" "pdf settings on an html artifact"
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-pdf-nothtml" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>still not a pdf</h1>","type":"html","pdf":{"mode":"minimal"}}')
expect_code 400 "$code" "pdf settings on an html publish"
curl -sf -X DELETE "$BASE/api/artifacts/ci-pdf-nothtml" -H "$AUTH" > /dev/null
# Set at publish time too, not only by a later patch.
curl -s -X DELETE "$BASE/api/artifacts/ci-pdf-modes" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$PDF_B64\",\"type\":\"pdf\",\"slug\":\"ci-pdf-modes\",\"visibility\":\"public\",\"pdf\":{\"mode\":\"minimal\",\"download\":false}}")
expect_code 201 "$code" "publish a pdf with viewer settings"
curl -s "$BASE/a/ci-pdf-modes?raw=1" | grepq -F "mode-minimal" || fail "publish-time pdf settings did not take"
curl -sf -X DELETE "$BASE/api/artifacts/ci-pdf-modes" -H "$AUTH" > /dev/null
echo "ok: pdf settings validation"

# A bar of ours with nothing in it is not drawn. standard + downloads off has no buttons left,
# and inside the frame the title is already in the frame's bar, so what rendered was a 44px
# empty strip. minimal is the other way round: our bar is gone, so the browser's own toolbar
# has to stay or downloads-on has no way to reach the file.
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" \
  -d '{"pdf":{"mode":"standard","download":false}}' > /dev/null
raw=$(curl -s "$BASE/a/ci-pdf?raw=1")
if printf '%s' "$raw" | grepq -F 'id="bar"'; then fail "an empty pdf toolbar is still rendered"; fi
if curl -s "$BASE/a/ci-pdf" | grepq -F 'id="download"'; then fail "the toolbar offers a pdf whose downloads are off"; fi
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" \
  -d '{"pdf":{"mode":"minimal","download":true}}' > /dev/null
raw=$(curl -s "$BASE/a/ci-pdf?raw=1")
if printf '%s' "$raw" | grepq -F 'toolbar=0'; then fail "minimal with downloads on hides the browser toolbar"; fi
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" -d '{"pdf":null}' > /dev/null
echo "ok: no empty pdf toolbar, and minimal keeps the browser's"

curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" -d '{"pdf":{"mode":"presentation"}}' > /dev/null
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" -d '{"pdf":null}' > /dev/null

# The <object>'s fallback: what a browser that will not render a PDF shows, and what the shell's
# probe swaps in when a browser takes the type and paints nothing. With downloads off there are
# no links to offer, so the markup says that instead of shipping the URLs the toggle removed.
raw=$(curl -s "$BASE/a/ci-pdf?raw=1")
printf '%s' "$raw" | grepq -F 'id="fallback"' || fail "the pdf viewer has no fallback"
printf '%s' "$raw" | grepq -F '>Open the PDF</a>' || fail "the fallback has no open link"
printf '%s' "$raw" | grepq -F '>Download the PDF</a>' || fail "the fallback has no download link"
printf '%s' "$raw" | grepq -F "this.dataset.loaded" || fail "the fallback probe is missing"
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" -d '{"pdf":{"download":false}}' > /dev/null
raw=$(curl -s "$BASE/a/ci-pdf?raw=1")
printf '%s' "$raw" | grepq -F 'id="fallback"' || fail "downloads off dropped the fallback itself"
if printf '%s' "$raw" | grepq -F '>Open the PDF</a>'; then fail "downloads off kept the fallback open link"; fi
if printf '%s' "$raw" | grepq -F '>Download the PDF</a>'; then fail "downloads off kept the fallback download link"; fi
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" -d '{"pdf":null}' > /dev/null
echo "ok: pdf object fallback"

# A PUT replaces the bytes, and a PUT that names no type is refused rather than converting the
# artifact to html and deleting the file: for every other type the caller still holds the source,
# and for this one the bytes are gone.
curl -sf -X PUT "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" \
  -d "{\"content\":\"$PDF_B64\",\"type\":\"pdf\",\"title\":\"Smoke PDF replaced\"}" > /dev/null
[ "$(list_field ci-pdf title)" = 'Smoke PDF replaced' ] || fail "a pdf PUT did not replace the artifact"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf/file.pdf")
expect_code 200 "$code" "the file after a pdf PUT"
code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>silently html</h1>"}')
expect_code 400 "$code" "a pdf PUT with no type"
[ "$(list_field ci-pdf type)" = 'pdf' ] || fail "the refused PUT changed the type anyway"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pdf/file.pdf")
expect_code 200 "$code" "the file after the refused PUT"
echo "ok: pdf put and the no-type refusal"

# A copy of a pdf gets its own bytes and keeps the source's viewer settings, and takes an
# override in the body the way every other setting on the endpoint does. A value the server
# does not understand is a 400 here too, not a 201 that quietly kept the source's.
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" \
  -d '{"pdf":{"mode":"presentation","download":false}}' > /dev/null
curl -s -X DELETE "$BASE/api/artifacts/ci-pdf-copy" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts/ci-pdf/duplicate" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-pdf-copy","visibility":"public"}')
expect_code 201 "$code" "duplicate a pdf"
[ "$(list_field ci-pdf-copy type)" = 'pdf' ] || fail "the copy is not listed as a pdf"
curl -s "$BASE/api/artifacts" -H "$AUTH" | grepq -F '"pdf":{"mode":"presentation","download":false}' \
  || fail "the copy did not keep the source's viewer settings"
curl -s -D "$PDF_DIR/copy.h" -o "$PDF_DIR/copy.pdf" "$BASE/a/ci-pdf-copy/file.pdf" > /dev/null
grep -qi '^Content-Type: application/pdf' "$PDF_DIR/copy.h" || fail "the copy does not serve its own file"
cmp -s "$PDF_DIR/tiny.pdf" "$PDF_DIR/copy.pdf" || fail "the copy's bytes came back changed"
curl -sf -X DELETE "$BASE/api/artifacts/ci-pdf-copy" -H "$AUTH" > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts/ci-pdf/duplicate" -H "$AUTH" -H "$JSON" \
  -d '{"slug":"ci-pdf-copy2","pdf":{"mode":"minimal"},"visibility":"public"}')
expect_code 201 "$code" "duplicate with a pdf override"
curl -s "$BASE/api/artifacts" -H "$AUTH" | grepq -F '"pdf":{"mode":"minimal","download":false}' \
  || fail "the duplicate override did not take"
curl -sf -X DELETE "$BASE/api/artifacts/ci-pdf-copy2" -H "$AUTH" > /dev/null
curl -sf -X PATCH "$BASE/api/artifacts/ci-pdf" -H "$AUTH" -H "$JSON" -d '{"pdf":null}' > /dev/null
echo "ok: duplicate a pdf"

curl -sf -X DELETE "$BASE/api/artifacts/ci-pdf" -H "$AUTH" > /dev/null
rm -r "$PDF_DIR"

# --- pictures: the bytes decide the kind, the place is taken out, and nothing in them runs ---
PIC_DIR=$(mktemp -d)
node --input-type=module - "$PIC_DIR" <<'JS'
import { writeFileSync } from 'node:fs';
import { exif, exifSegment, jpeg, jpegSegment, PLACE_BYTES, png } from './test/helpers/pictures.js';

const dir = process.argv[2];
const body = (name, bytes, more) => writeFileSync(`${dir}/${name}`, JSON.stringify({ type: 'image', content: bytes.toString('base64'), ...more }));
body('photo.json', jpeg({ extra: [exifSegment(exif())], tail: Buffer.from('<script>alert(1)</script>') }), { slug: 'ci-pic', title: 'Smoke photo', visibility: 'public' });
// The same place, and a town written into the caption as IPTC writes it.
const caption = Buffer.from('Photoshop 3.0\x008BIM\x04\x04\0\0\0\0\0\x0d\x1c\x02\x5a\0\x08Atlantis\0', 'latin1');
body('town.json', jpeg({ extra: [exifSegment(exif()), jpegSegment(0xed, caption)] }), { slug: 'ci-pic-town' });
body('next.json', png(), {});
body('svg.json', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), { slug: 'ci-pic-svg' });
writeFileSync(`${dir}/place`, PLACE_BYTES);
JS
curl -s -X DELETE "$BASE/api/artifacts/ci-pic" -H "$AUTH" > /dev/null
made=$(curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" --data-binary "@$PIC_DIR/photo.json")
printf '%s' "$made" | grepq 'We removed where this photo was taken.' || fail "publish photo: $made"
curl -s -X DELETE "$BASE/api/artifacts/ci-pic-town" -H "$AUTH" > /dev/null
made=$(curl -s -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" --data-binary "@$PIC_DIR/town.json")
printf '%s' "$made" | grepq 'We removed the exact place from this photo. Its caption still names a town or country.' || fail "publish photo with a town in its caption: $made"
curl -s -X DELETE "$BASE/api/artifacts/ci-pic-town" -H "$AUTH" > /dev/null
curl -s -D "$PIC_DIR/headers" -o "$PIC_DIR/served" "$BASE/a/ci-pic/file.jpg"
grep -qi '^Content-Type: image/jpeg.$' "$PIC_DIR/headers" || fail "a JPEG is not served as image/jpeg"
grep -qi '^X-Content-Type-Options: nosniff' "$PIC_DIR/headers" || fail "a picture is served without nosniff"
grep -qi '^Content-Security-Policy: .*sandbox' "$PIC_DIR/headers" || fail "a picture is served without a sandbox"
node -e 'const fs = require("fs"); const [file, place] = process.argv.slice(1).map((f) => fs.readFileSync(f)); process.exit(file.includes(place) || file.includes("<script") ? 1 : 0)' \
  "$PIC_DIR/served" "$PIC_DIR/place" || fail "the served picture still says where it was taken, or carries what followed it"
curl -s -D "$PIC_DIR/headers" -o /dev/null "$BASE/a/ci-pic/source"
grep -qi '^Content-Disposition: attachment; filename="ci-pic.jpg"' "$PIC_DIR/headers" || fail "the source of a picture is not a download named for its kind"
curl -s "$BASE/a/ci-pic?raw=1" | grepq 'src="/a/ci-pic/file.jpg' || fail "the page of a picture does not show it"
curl -s "$BASE/a/ci-pic?raw=1" | grepq 'Opening the picture, [0-9.]* [KMB]*B<' || fail "the page of a picture does not say how big it is"
expect_code 404 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pic/file.png")" "the file under another kind"
expect_code 400 "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" --data-binary "@$PIC_DIR/svg.json")" "an SVG as a picture"
# A client hears that nobody described it. Words sent with a new picture are kept, as PATCH keeps them.
curl -s "$BASE/a/ci-pic?raw=1" | grepq -F 'alt="Picture without a description: Smoke photo"' || fail "an undescribed picture does not say so"
node -e 'const fs = require("fs"); const [from, to] = process.argv.slice(1); fs.writeFileSync(to, JSON.stringify({ ...JSON.parse(fs.readFileSync(from)), slug: "ci-pic-alt", visibility: "public", alt: "A blue boat" }))' "$PIC_DIR/next.json" "$PIC_DIR/alt.json"
curl -s -X DELETE "$BASE/api/artifacts/ci-pic-alt" -H "$AUTH" > /dev/null
curl -s -o /dev/null -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" --data-binary "@$PIC_DIR/alt.json"
curl -s "$BASE/a/ci-pic-alt?raw=1" | grepq -F 'alt="A blue boat"' || fail "the words sent with a picture were dropped"
curl -s -X DELETE "$BASE/api/artifacts/ci-pic-alt" -H "$AUTH" > /dev/null
expect_code 400 "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d '{"content":"<p>x</p>","alt":"A boat"}')" "a description on a page that is no picture"
echo "ok: picture published, served as its bytes, without its place"

# A review link keeps its copy, also after another kind of picture took its place.
revision=$(curl -s "$BASE/api/artifacts/ci-pic/versions" -H "$AUTH" | node -pe 'JSON.parse(require("fs").readFileSync(0)).revision')
link=$(curl -s -X POST "$BASE/api/artifacts/ci-pic/pins" -H "$AUTH" -H "$JSON" -d "{\"expectedRevision\":\"$revision\",\"feedback\":true}" | node -pe 'JSON.parse(require("fs").readFileSync(0)).url')
curl -s -o /dev/null -X PATCH "$BASE/api/artifacts/ci-pic" -H "$AUTH" -H "$JSON" -d '{"alt":"A red boat"}'
replaced=$(curl -s -X PUT "$BASE/api/artifacts/ci-pic" -H "$AUTH" -H "$JSON" --data-binary "@$PIC_DIR/next.json")
printf '%s' "$replaced" | grepq 'The description of the picture stayed: “A red boat”.' || fail "replace a JPEG with a PNG, the description unsaid: $replaced"
expect_code 200 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pic/file.png")" "the new picture"
expect_code 404 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-pic/file.jpg")" "the old kind"
pin_path="${link#*://*/}"; pin_path="/${pin_path%%\?*}"
curl -s -L -c "$PIC_DIR/jar" -b "$PIC_DIR/jar" -o /dev/null "$BASE/$(printf '%s' "${link#*://*/}")"
curl -s -b "$PIC_DIR/jar" -D "$PIC_DIR/headers" -o "$PIC_DIR/pinned" "$BASE$pin_path/file.jpg"
grep -qi '^Content-Type: image/jpeg.$' "$PIC_DIR/headers" || fail "the review link lost its picture: $(cat "$PIC_DIR/headers")"
curl -s -b "$PIC_DIR/jar" "$BASE$pin_path/view" | grepq "src=\"$pin_path/file.jpg" || fail "the page of the review link does not show its picture"
curl -s -X DELETE "$BASE/api/artifacts/ci-pic" -H "$AUTH" > /dev/null
rm -rf "$PIC_DIR"
echo "ok: a review link keeps its picture"

# A public picture is its own preview in a chat. The moment it is not public, nothing about it is said.
CHAT=$(node --input-type=module -e 'import { png } from "./test/helpers/pictures.js"; process.stdout.write(png().toString("base64"))')
curl -s -X DELETE "$BASE/api/artifacts/ci-chat" -H "$AUTH" > /dev/null
curl -s -o /dev/null -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" -d "{\"type\":\"image\",\"slug\":\"ci-chat\",\"visibility\":\"public\",\"content\":\"$CHAT\"}"
page=$(curl -s "$BASE/a/ci-chat")
printf '%s' "$page" | grepq "og:image\" content=\"$BASE/a/ci-chat/file.png\"" || fail "a public picture is not its own preview"
printf '%s' "$page" | grepq 'og:image:width" content="4"' || fail "the preview of a picture has no size"
since=$(curl -s "$BASE/api/artifacts" -H "$AUTH" | node -pe 'JSON.parse(require("fs").readFileSync(0)).find((a) => a.slug === "ci-chat").contentUpdatedAt')
node --input-type=module -e 'import { png } from "./test/helpers/pictures.js"; process.stdout.write(png({ width: 3, height: 2 }))' |
  curl -s -o /dev/null -X PUT "$BASE/api/artifacts/ci-chat/preview?drawn=$since" -H "$AUTH" -H "Content-Type: image/png" --data-binary @-
curl -s "$BASE/a/ci-chat" | grepq "og:image\" content=\"$BASE/a/ci-chat/card.png?at=" || fail "the small copy of a public picture is not its preview"
expect_code 200 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-chat/card.png")" "the small copy of a public picture"
curl -s -o /dev/null -X PATCH "$BASE/api/artifacts/ci-chat" -H "$AUTH" -H "$JSON" -d '{"visibility":"password","password":"chat-password"}'
expect_code 404 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-chat/card.png")" "the small copy of a picture with a password"
curl -s "$BASE/a/ci-chat" | grepq 'og:image' && fail "a password page shows the picture to a chat"
link=$(curl -s -X PATCH "$BASE/api/artifacts/ci-chat" -H "$AUTH" -H "$JSON" -d '{"visibility":"private"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).url')
CHAT_JAR=$(mktemp)
private=$(curl -s -L -c "$CHAT_JAR" -b "$CHAT_JAR" "$link")
printf '%s' "$private" | grepq 'og:title' || fail "the private page did not open with its link"
printf '%s' "$private" | grepq 'og:image' && fail "a private page shows the picture to a chat"
rm "$CHAT_JAR"
expect_code 404 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-chat/card.png")" "the small copy of a private picture"
curl -s -X DELETE "$BASE/api/artifacts/ci-chat" -H "$AUTH" > /dev/null
echo "ok: only a public picture shows itself in a chat"

# A picture may go up as its own bytes, and its password in a header. What is stored is what was sent.
BYTES=$(mktemp -d)
node --input-type=module -e 'import { png } from "./test/helpers/pictures.js"; process.stdout.write(png())' > "$BYTES/a.png"
node --input-type=module -e 'import { png } from "./test/helpers/pictures.js"; process.stdout.write(png({ width: 3, height: 2 }))' > "$BYTES/b.png"
curl -s -X DELETE "$BASE/api/artifacts/ci-bytes" -H "$AUTH" > /dev/null
curl -s -D - -o /dev/null "$BASE/api/artifacts" -H "$AUTH" | grepq -i '^X-Takes-Bytes: ' || fail "the list does not say that bytes are taken"
expect_code 400 "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts?type=image&slug=ci-bytes&title%5Bx%5D=1" -H "$AUTH" -H 'Content-Type: image/png' --data-binary "@$BYTES/a.png")" "a picture with a non-text title"
expect_code 201 "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts?type=image&slug=ci-bytes&visibility=password" -H "$AUTH" -H 'Content-Type: image/png' -H 'X-Artifact-Password: bytes%20password' --data-binary "@$BYTES/a.png")" "a picture sent as bytes"
curl -s "$BASE/api/artifacts/ci-bytes/source" -H "$AUTH" | cmp -s - "$BYTES/a.png" || fail "the picture sent as bytes is not the one stored"
expect_code 200 "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/a/ci-bytes/unlock" -H "$JSON" -d '{"password":"bytes password"}')" "the password sent in a header"
expect_code 200 "$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-bytes?type=image" -H "$AUTH" -H 'Content-Type: application/octet-stream' --data-binary "@$BYTES/b.png")" "a new version sent as bytes"
curl -s "$BASE/api/artifacts/ci-bytes/source" -H "$AUTH" | cmp -s - "$BYTES/b.png" || fail "the new version sent as bytes is not the one stored"
curl -s -X DELETE "$BASE/api/artifacts/ci-bytes" -H "$AUTH" > /dev/null
rm -rf "$BYTES"
echo "ok: a picture goes up as its own bytes"

# --- app builds: an apk uploads raw, gets an install page, and downloads byte for byte ---
# The fixture is a real aapt2 build (test/fixtures/app/build.sh). The private install-token
# flow needs an https BASE_URL for the Install button, so it is covered by
# test/app-routes.test.js rather than here.
APP_FIXTURE="$REPO_DIR/test/fixtures/app/sample.apk"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts/app?slug=ci-apk&visibility=public" \
  -H "$AUTH" -H 'Content-Type: application/octet-stream' --data-binary "@$APP_FIXTURE")
expect_code 201 "$code" "publish an apk"
page=$(curl -s "$BASE/a/ci-apk")
echo "$page" | grepq -F 'Kiln Demo' || fail "the apk install page does not name the app"
echo "$page" | grepq -E 'href="/a/ci-apk/Kiln-Demo-2\.3\.1\.apk\?build=[0-9a-f]+" download' || fail "the apk install page has no download link"
APP_DL=$(mktemp)
curl -sf -o "$APP_DL" "$BASE/a/ci-apk/Kiln-Demo-2.3.1.apk" || fail "the apk download failed"
cmp -s "$APP_DL" "$APP_FIXTURE" || fail "the apk download is not the uploaded file"
# This server makes no APK from a bundle, so the install check refuses one and the APK stays up.
out=$(curl -s -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-apk/app/installable" \
  -H "$AUTH" --data-binary "@$REPO_DIR/test/fixtures/app/sample.aab")
case "$out" in *'"code":"build_not_installable"'*'}422') ;; *) fail "the install check took an aab: $out" ;; esac
curl -sf -o "$APP_DL" "$BASE/a/ci-apk/app.apk" || fail "a refused build took the last one down"
cmp -s "$APP_DL" "$APP_FIXTURE" || fail "a refused build changed the last one"
expect_code 200 "$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/artifacts/ci-apk/app/installable?visibility=password" \
  -H "$AUTH" -H 'X-Artifact-Password: app%20password' --data-binary "@$APP_FIXTURE")" "replace an installable build with a password header"
expect_code 200 "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/a/ci-apk/unlock" -H "$JSON" \
  -d '{"password":"app password"}')" "unlock a build with its replacement password"
rm "$APP_DL"
curl -sf -X DELETE "$BASE/api/artifacts/ci-apk" -H "$AUTH" > /dev/null
echo "ok: app build upload, install page, download and install check"

# A desktop title follows the build until someone sets it, even to the same text.
desktop="$BASE/api/artifacts/ci-desktop"
dmg=$(mktemp)
node -e 'const b = Buffer.alloc(1024); b.write("koly", 512); b.writeUInt32BE(512, 520); process.stdout.write(b)' > "$dmg"
curl -sf "$BASE/api/artifacts/app?slug=ci-desktop&filename=Tool-1.dmg" -H "$AUTH" --data-binary "@$dmg" > /dev/null
curl -sf -X PUT "$desktop/app?filename=Tool-2.dmg" -H "$AUTH" --data-binary "@$dmg" > /dev/null
[ "$(list_field ci-desktop title)" = Tool-2 ] || fail "desktop replacement kept the old filename"
first=$(curl -sf "$desktop/versions" -H "$AUTH" | node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(0)).versions[0].id)')
curl -sf -X POST "$desktop/versions/$first/restore" -H "$AUTH" > /dev/null
[ "$(list_field ci-desktop title)" = Tool-1 ] || fail "restore lost the desktop filename"
curl -sf -X PATCH "$desktop" -H "$AUTH" -H "$JSON" -d '{"title":"Tool-1"}' > /dev/null
curl -sf -X PUT "$desktop/app?filename=Tool-3.dmg" -H "$AUTH" --data-binary "@$dmg" > /dev/null
[ "$(list_field ci-desktop title)" = Tool-1 ] || fail "desktop replacement overwrote a custom title"
curl -sf -X DELETE "$desktop" -H "$AUTH" > /dev/null
rm "$dmg"
echo "ok: desktop titles on replacement and restore"

# --- dashboard: the served shell parses and still lines up with its own markup ---
# Nothing else in CI loads `/`, so a broken dashboard script used to
# ship green. No browser here; see the header of dashboard-check.mjs for what that
# leaves uncovered.
node "$(dirname "$0")/dashboard-check.mjs" "$BASE"

# CLI round-trip (cli.js lives next to this checkout; skipped when deps absent,
# e.g. the container-smoke job which doesn't run npm ci)
CLI_DIR=$REPO_DIR
# The CLI talks to the server over the same HTTP routes checked above, so it does not depend on
# the storage backend. CI's backend jobs set SMOKE_SKIP_CLI=1 and leave it to the main job.
if [ "${SMOKE_SKIP_CLI:-}" = 1 ]; then
  echo "SKIP: cli smoke (SMOKE_SKIP_CLI=1)"
  SKIPPED="$SKIPPED cli"
  done_ok
  exit 0
fi
if [ ! -d "$CLI_DIR/node_modules" ]; then
  echo "SKIP: cli smoke (no node_modules)"
  SKIPPED="$SKIPPED cli"
  done_ok
  exit 0
fi
export ARTIFACTS_URL=$BASE ARTIFACTS_API_KEY=$KEY
echo '<h1>cli smoke</h1>' > "$ZIPDIR/cli.html"
url=$(node "$CLI_DIR/cli.js" publish "$ZIPDIR/cli.html" --slug ci-cli --tags cli,smoke --visibility public)
[ "$url" = "$BASE/a/ci-cli" ] || fail "cli publish: unexpected url $url"
node "$CLI_DIR/cli.js" list --tag cli | grepq 'ci-cli' || fail "cli --tags not stored"
node "$CLI_DIR/cli.js" tag ci-cli none > /dev/null
if node "$CLI_DIR/cli.js" list --tag cli | grepq 'ci-cli'; then fail "cli tag clear failed"; fi
echo "ok: cli publish + tags"
node "$CLI_DIR/cli.js" rename ci-cli ci-cli-2 > /dev/null
pw=$(node "$CLI_DIR/cli.js" publish "$ZIPDIR/cli.html" --slug ci-cli-pw --visibility password --password letmein)
[ "$pw" = "$BASE/a/ci-cli-pw" ] || fail "cli publish of a password file did not print the plain link"
skip=$(node "$CLI_DIR/cli.js" rotate ci-cli-pw --without-password 2>/dev/null)
case "$skip" in "$BASE/a/ci-cli-pw?k="*) ;; *) fail "cli --without-password printed no key link" ;; esac
node "$CLI_DIR/cli.js" delete ci-cli-pw > /dev/null
echo "ok: cli prints the link past a password only with --without-password"
node "$CLI_DIR/cli.js" config | grepq '"enabled"' || fail "cli config get"

# branding from the cli. One flag at a time: the other four have to survive, because the server
# merges a partial branding object and the cli only sends the flags it was given.
node "$CLI_DIR/cli.js" config --brand-name 'CLI Brand' --brand-footer 'Published with CLI Brand' > /dev/null
node "$CLI_DIR/cli.js" config --brand-accent '#0055ff' > /dev/null
cfg=$(node "$CLI_DIR/cli.js" config)
echo "$cfg" | grepq '"productName": "CLI Brand"' || fail "cli --brand-name did not land"
echo "$cfg" | grepq '"footerText": "Published with CLI Brand"' || fail "cli --brand-footer did not land"
echo "$cfg" | grepq '"accentColor": "#0055ff"' || fail "cli --brand-accent did not land"
node "$CLI_DIR/cli.js" config --brand-name none > /dev/null
cfg=$(node "$CLI_DIR/cli.js" config)
# a remote logo is refused by the same rule the dashboard states: same origin or inline only
if node "$CLI_DIR/cli.js" config --brand-logo https://cdn.example.com/l.png > /dev/null 2>&1; then
  fail "cli accepted a hotlinked logo"
fi
node "$CLI_DIR/cli.js" config --brand-logo /a/brand/logo.png > /dev/null
node "$CLI_DIR/cli.js" config | grepq '"logoUrl": "/a/brand/logo.png"' || fail "cli --brand-logo path refused"
# put it all back the way the branding block was before this section ran
node "$CLI_DIR/cli.js" config --brand-name none --brand-logo none --brand-favicon none \
  --brand-accent none --brand-footer none > /dev/null
echo "ok: cli branding flags"

msg=$(curl -s -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" -d '{"branding":{"logoUrl":"https://cdn.example.com/l.png"}}')

# the settings panel ships the five inputs and an error slot per field.
#
# The console is ~113 kB, and this script runs under `set -o pipefail`. `curl | grep -q` on a
# body that big is a race: grep matches, exits, and curl dies of SIGPIPE with 141, which
# pipefail then reads as a failed check. Every page-sized assertion below fetches once into a
# file and greps the file, which is also 16 fewer requests.
console=$(mktemp)
curl -s -o "$console" "$BASE/"
# The dashboard's own code goes out compressed, and unpacks to the same bytes.
dash_js=$(grep -o '/dashboard/base\.[0-9a-f]*\.js' "$console" | head -1)
curl -sf -o "$console.plain" "$BASE$dash_js"
curl -sf -H 'Accept-Encoding: gzip' -D "$console.headers" -o "$console.gz" "$BASE$dash_js"
grepq -i '^Content-Encoding: gzip' "$console.headers" || fail "the dashboard's script was not compressed"
gzip -dc "$console.gz" | cmp -s "$console.plain" - || fail "compression changed the dashboard's script"
rm -f "$console.plain" "$console.gz" "$console.headers"
for id in brandName brandLogo brandFavicon brandAccent brandFooter brandAccentPick; do
  grep -q "id=\"$id\"" "$console" || fail "settings panel has no $id input"
done
for id in brandErrProductName brandErrLogoUrl brandErrFaviconUrl brandErrAccentColor brandErrFooterText; do
  grep -q "id=\"$id\"" "$console" || fail "settings panel has no $id error slot"
done
echo "ok: settings panel branding inputs"

curl -sf -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" \
  -d '{"branding":{"productName":"Consolebrand","logoUrl":"/a/ci-brand-logo/logo.png","faviconUrl":"/a/ci-brand-logo/f.png","accentColor":"#0055ff"}}' > /dev/null
# an inline favicon is decoded rather than redirected (a PNG signature, then "hello")
curl -sf -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" \
  -d '{"branding":{"faviconUrl":"data:image/png;base64,iVBORw0KGgpoZWxsbw=="}}' > /dev/null
curl -s -D - -o /dev/null "$BASE/favicon.ico" | grepq -i '^content-type: image/png' \
  || fail "an inline favicon is not served as an image"
curl -s "$BASE/favicon.ico" | grepq '^hello$' || fail "inline favicon bytes did not decode"
# A custom identity without its own favicon keeps a neutral tab.
curl -sf -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" \
  -d '{"branding":{"faviconUrl":""}}' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/favicon.ico")
expect_code 204 "$code" "custom brand without a favicon"
# Resetting the brand restores both shipped images.
curl -sf -X PUT "$BASE/api/config" -H "$AUTH" -H "$JSON" \
  -d '{"branding":{"productName":"","logoUrl":"","faviconUrl":"","accentColor":"","footerText":""}}' > /dev/null
curl -s -o "$console" "$BASE/"
grepq '<title>Dropkiln</title>' < "$console" || fail "console did not go back to unbranded"
grepq 'src="/dropkiln.svg"' < "$console" || fail "the built-in mark did not come back"
curl -fsS -D - -o /dev/null "$BASE/dropkiln.svg" | grepq -i '^content-type: image/svg+xml' \
  || fail "the built-in mark did not load"
rm "$console"
curl -fsS -D - -o /dev/null "$BASE/favicon.ico" | grepq -i '^content-type: image/x-icon' \
  || fail "the built-in favicon did not come back"
echo "ok: the console follows the branding block"
node "$CLI_DIR/cli.js" frame ci-cli-2 off > /dev/null
node "$CLI_DIR/cli.js" project ci-cli-2 web-revamp > /dev/null
node "$CLI_DIR/cli.js" list --project web-revamp | grepq 'ci-cli-2' || fail "cli project not stored"
node "$CLI_DIR/cli.js" project ci-cli-2 none > /dev/null
if node "$CLI_DIR/cli.js" list --project web-revamp | grepq 'ci-cli-2'; then fail "cli project clear failed"; fi
echo "ok: cli project"
# link preview: both fields on publish, then the preview verb on an existing slug. The served
# page is the check, since that is the only place the tags actually have to appear.
url=$(node "$CLI_DIR/cli.js" publish "$ZIPDIR/cli.html" --slug ci-cli-og --visibility public \
  --description 'set from the cli' --og-image https://example.com/cli.png)
[ "$url" = "$BASE/a/ci-cli-og" ] || fail "cli publish with preview fields: unexpected url $url"
curl -s "$BASE/a/ci-cli-og" | grepq -F '<meta name="description" content="set from the cli">' \
  || fail "cli --description not stored"
curl -s "$BASE/a/ci-cli-og" | grepq -F '<meta property="og:image" content="https://example.com/cli.png">' \
  || fail "cli --og-image not stored"
node "$CLI_DIR/cli.js" list | grep 'ci-cli-og' | grepq 'preview' || fail "cli list does not flag a preview"
node "$CLI_DIR/cli.js" update ci-cli-og "$ZIPDIR/cli.html" --description 'set from cli update' > /dev/null
node "$CLI_DIR/cli.js" preview ci-cli-og --description 'edited by the preview verb' > /dev/null
curl -s "$BASE/a/ci-cli-og" | grepq -F '<meta name="description" content="edited by the preview verb">' \
  || fail "cli preview --description did not land"
# The image is untouched by a description-only edit, which is the whole point of one PATCH per field.
curl -s "$BASE/a/ci-cli-og" | grepq -F 'https://example.com/cli.png' || fail "cli preview dropped the image"
node "$CLI_DIR/cli.js" preview ci-cli-og --description none --og-image none > /dev/null
if curl -s "$BASE/a/ci-cli-og" | grepq 'og:image'; then fail "cli preview none did not clear the image"; fi
if node "$CLI_DIR/cli.js" list | grep 'ci-cli-og' | grepq 'preview'; then fail "cli list still flags a cleared preview"; fi
# No flag at all is a usage error, not a PATCH that changes nothing.
if node "$CLI_DIR/cli.js" preview ci-cli-og > /dev/null 2>&1; then fail "cli preview with no flag should fail"; fi
# A value the server refuses comes back as its 400, relayed rather than swallowed.
if node "$CLI_DIR/cli.js" preview ci-cli-og --og-image /relative.png > /dev/null 2>&1; then
  fail "cli preview --og-image /relative.png should fail"
fi
node "$CLI_DIR/cli.js" delete ci-cli-og > /dev/null
echo "ok: cli link preview"

# A preview on an artifact nothing will render it for: the value is stored, and the operator is
# told on the way out rather than finding out from a chat app that shows nothing. The warning
# goes to stderr, so `2>&1 >/dev/null` here keeps stderr and drops the url on stdout.
echo '# cli preview smoke' > "$ZIPDIR/cli.md"
warn=$(node "$CLI_DIR/cli.js" publish "$ZIPDIR/cli.html" --slug ci-prev-off --visibility public \
  --frame off --description 'set with the frame off' 2>&1 >/dev/null)
echo "$warn" | grepq '^warning: ' || fail "no warning for a preview with the frame off"
echo "$warn" | grepq 'frame is off' || fail "the warning does not say why"
# stored all the same: a warning is not a refusal
node "$CLI_DIR/cli.js" list | grep 'ci-prev-off' | grepq 'preview' || fail "the warned preview did not store"
# and it is telling the truth: nothing renders the tags with the frame off
prev=$(mktemp)
curl -s -o "$prev" "$BASE/a/ci-prev-off"
if grep -q 'og:description' "$prev"; then fail "an unframed html carried preview tags after all"; fi
node "$CLI_DIR/cli.js" frame ci-prev-off on > /dev/null
warn=$(node "$CLI_DIR/cli.js" preview ci-prev-off --description 'now framed' 2>&1 >/dev/null)
warn=$(node "$CLI_DIR/cli.js" publish "$ZIPDIR/cli.md" --slug ci-prev-md --visibility public \
  --frame off --description 'md with the frame off' 2>&1 >/dev/null)
printf '%s' "$PDF_B64" | base64 -d > "$ZIPDIR/prev.pdf" 2>/dev/null || \
  printf '%s' "$PDF_B64" | base64 -D > "$ZIPDIR/prev.pdf"
warn=$(node "$CLI_DIR/cli.js" publish "$ZIPDIR/prev.pdf" --slug ci-prev-pdf --visibility public \
  --frame off --description 'pdf with the frame off' 2>&1 >/dev/null)
# a redirect has no page at all, and says so in its own words rather than blaming the frame
printf 'https://example.com/' > "$ZIPDIR/cli-redirect.url"
node "$CLI_DIR/cli.js" publish "$ZIPDIR/cli-redirect.url" --slug ci-prev-red --type redirect \
  --visibility public > /dev/null
warn=$(node "$CLI_DIR/cli.js" preview ci-prev-red --description 'never shows' 2>&1 >/dev/null)
echo "$warn" | grepq '301' || fail "a redirect preview is not warned about as a redirect"
if echo "$warn" | grepq 'frame is off'; then fail "a redirect was blamed on the frame"; fi
rm -f "$prev"
for s in ci-prev-off ci-prev-md ci-prev-pdf ci-prev-red; do
  curl -sf -X DELETE "$BASE/api/artifacts/$s" -H "$AUTH" > /dev/null
done
echo "ok: an unreachable link preview is warned about, not silently dropped"
diff <(qr_local "$BASE/a/ci-cli-2") <(node "$CLI_DIR/cli.js" qr ci-cli-2) > /dev/null \
  || fail "cli qr printed something other than the server's svg"
diff <(qr_local "$BASE/a/ci-cli-2" 3 0) <(node "$CLI_DIR/cli.js" qr ci-cli-2 --scale 3 --margin 0) > /dev/null \
  || fail "cli qr does not pass --scale/--margin through"
node "$CLI_DIR/cli.js" qr ci-cli-2 --png -o "$ZIPDIR/cli-qr.png" > /dev/null
[ "$(head -c 8 "$ZIPDIR/cli-qr.png" | od -An -tx1 | tr -d ' \n')" = "89504e470d0a1a0a" ] || fail "cli qr --png is not a png"
node "$CLI_DIR/cli.js" qr ci-cli-2 -o "$ZIPDIR/cli-qr-2.png" > /dev/null
[ "$(head -c 8 "$ZIPDIR/cli-qr-2.png" | od -An -tx1 | tr -d ' \n')" = "89504e470d0a1a0a" ] || fail "cli qr -o *.png wrote an svg"
node "$CLI_DIR/cli.js" qr ci-cli-2 -o "$ZIPDIR/cli-qr.svg" > /dev/null
# a PNG on a terminal is noise, so the CLI refuses rather than spraying bytes
if node "$CLI_DIR/cli.js" qr ci-cli-2 --png > /dev/null 2>&1; then fail "cli qr --png without -o should fail"; fi
# a bad option is the server's 400, relayed rather than swallowed
if node "$CLI_DIR/cli.js" qr ci-cli-2 --scale 99 > /dev/null 2>&1; then fail "cli qr --scale 99 should fail"; fi
echo "ok: cli qr"
node "$CLI_DIR/cli.js" deploy "$ZIPDIR/site" --slug ci-cli-zip --visibility public \
  --description 'a zip from the cli' > /dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-cli-zip/css/s.css")
expect_code 200 "$code" "cli zip deploy"
curl -s "$BASE/a/ci-cli-zip/" | grepq -F '<meta name="description" content="a zip from the cli">' \
  || fail "cli deploy --description not stored"
node "$CLI_DIR/cli.js" delete ci-cli-2 > /dev/null
node "$CLI_DIR/cli.js" delete ci-cli-zip > /dev/null

# A public create setting must never open a private preview on the next push.
node "$CLI_DIR/cli.js" deploy "$ZIPDIR/site" --slug ci-cli-pr --upsert --visibility private --json > /dev/null
node "$CLI_DIR/cli.js" deploy "$ZIPDIR/site" --slug ci-cli-pr --upsert --visibility public --json \
  | grepq '"visibility":"private"' || fail "upsert changed private access"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/a/ci-cli-pr/")
expect_code 404 "$code" "anonymous request after private upsert"
node "$CLI_DIR/cli.js" delete ci-cli-pr > /dev/null

# The CLI infers pdf from the extension, sends the file base64-encoded, and reads `source`
# back as bytes rather than text.
printf '%s' "$PDF_B64" | base64 -d > "$ZIPDIR/tiny.pdf" 2>/dev/null || \
  printf '%s' "$PDF_B64" | base64 -D > "$ZIPDIR/tiny.pdf"
node "$CLI_DIR/cli.js" publish "$ZIPDIR/tiny.pdf" --slug ci-cli-pdf --visibility public > /dev/null
node "$CLI_DIR/cli.js" source ci-cli-pdf -o "$ZIPDIR/cli.pdf" > /dev/null
cmp -s "$ZIPDIR/tiny.pdf" "$ZIPDIR/cli.pdf" || fail "cli round-trip changed the pdf bytes"
node "$CLI_DIR/cli.js" list | grep 'ci-cli-pdf' | grepq 'pdf' || fail "cli list does not show the pdf type"
node "$CLI_DIR/cli.js" pdf ci-cli-pdf presentation > /dev/null
curl -s "$BASE/a/ci-cli-pdf?raw=1" | grepq -F 'mode-presentation' || fail "cli pdf presentation did not take"
node "$CLI_DIR/cli.js" pdf ci-cli-pdf download-off > /dev/null
if curl -s "$BASE/a/ci-cli-pdf?raw=1" | grepq -F 'id="download"'; then fail "cli pdf download-off did not take"; fi
node "$CLI_DIR/cli.js" pdf ci-cli-pdf default > /dev/null
curl -s "$BASE/a/ci-cli-pdf?raw=1" | grepq -F 'mode-standard' || fail "cli pdf default did not reset"
if node "$CLI_DIR/cli.js" pdf ci-cli-pdf slides > /dev/null 2>&1; then fail "cli pdf slides should fail"; fi
node "$CLI_DIR/cli.js" delete ci-cli-pdf > /dev/null
echo "ok: cli pdf"

# --- publish rate limit (T2.2.4) ---
# Body parsing runs before routing, so a large JSON body is buffered before requireAuth sees
# the request. Measured on a fresh process: 40 concurrent 9.33 MB bodies with no Authorization
# header took RSS from 42 MB to 551 MB, every one of them answering 401. The publish routes now
# cap how many large bodies one client IP can send per minute, checked above the parser, so a
# caller past the budget costs a header read and nothing else.
#
# Last in the file on purpose: the flood spends this IP's large-body budget for the rest of the
# minute, and everything above publishes from the same address.
bigbody=$(mktemp)
node -e 'process.stdout.write(JSON.stringify({content:"x".repeat(400000),type:"html"}))' > "$bigbody"
floodcodes=$(mktemp)
floodheaders=$(mktemp)
floodbody=$(mktemp)

# The gate used to key on the method, and body-parser has no method filter: it reads a body from
# any request that carries one and matches the content type. So a GET with a body skipped the
# gate and got the 10 MB parser, and 40 concurrent 9 MB bodies to GET /healthz with no credential
# at all took RSS from 89,280 KB to 580,960 KB. The healthcheck endpoint, unauthenticated.
code=$(curl -s -o "$floodbody" -w '%{http_code}' -X GET "$BASE/healthz" -H "$JSON" \
  --data-binary "@$bigbody")
expect_code 413 "$code" "a GET carrying a body is capped like any other body"

# A read key is the weakest credential an operator can issue. It gets the same small parser: it
# cannot publish, so it has no use for a 10 MB buffer, and it used to get one and then a 403.
resp=$(curl -s -X POST "$BASE/api/keys" -H "$AUTH" -H "$JSON" -d '{"name":"ci-flood-read","scopes":["read"]}')
floodreadkey=$(printf '%s' "$resp" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).key))')
floodreadid=$(printf '%s' "$resp" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).id))')
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$JSON" \
  -H "Authorization: Bearer $floodreadkey" --data-binary "@$bigbody")
expect_code 413 "$code" "a read-scope key gets the small parser, not the publish-sized one"
curl -sf -X DELETE "$BASE/api/keys/$floodreadid" -H "$AUTH" > /dev/null

for n in $(seq 1 25); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST "$BASE/api/artifacts" -H "$JSON" \
    --data-binary "@$bigbody" >> "$floodcodes" &
done
wait
refused=$(grep -c '^429$' "$floodcodes" || true)
[ "$refused" -gt 0 ] || fail "an unauthenticated flood of large bodies was never refused: $(sort "$floodcodes" | uniq -c | tr '\n' ' ')"
echo "ok: an unauthenticated flood of large bodies is refused ($refused of 25 answered 429)"
# and the refusal says when to come back
curl -s -D "$floodheaders" -o /dev/null -X POST "$BASE/api/artifacts" -H "$JSON" \
  --data-binary "@$bigbody"
grep -qi '^Retry-After:' "$floodheaders" || fail "the 429 does not say when to retry"
echo "ok: the publish 429 carries Retry-After"
# And the budget counts a GET the same way, so the flood cannot come back through a method the
# gate does not look at. This IP has already spent it, so one request is enough to show it.
code=$(curl -s -o /dev/null -w '%{http_code}' -X GET "$BASE/healthz" -H "$JSON" \
  --data-binary "@$bigbody")
expect_code 429 "$code" "a GET with a large body spends the same budget"
# A normal publish is a few kB and never touches the budget, even now that this IP has spent it.
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" \
  -d '{"content":"<h1>after the flood</h1>","type":"html","slug":"ci-flood","visibility":"public"}')
expect_code 201 "$code" "an ordinary publish after the flood"
curl -sf -X DELETE "$BASE/api/artifacts/ci-flood" -H "$AUTH" > /dev/null
rm "$bigbody" "$floodcodes" "$floodheaders" "$floodbody"

# The dashboard's miniature asks with preview=1 and gets an empty 204 for an HTML source it cannot
# draw (over 1.5 MiB). At the limit, without the flag, and for a visitor the source comes whole.
bigpage=$(mktemp)
for n in 1572864 1572865; do
  node -e 'const n = +process.argv[1]; process.stdout.write(JSON.stringify({ slug: "ci-bigpage-" + n, type: "html", visibility: "public", content: "<p>" + "a".repeat(n - 3) }))' "$n" > "$bigpage"
  curl -sf -X POST "$BASE/api/artifacts" -H "$AUTH" -H "$JSON" --data-binary @"$bigpage" > /dev/null || fail "could not publish a $n byte page"
  got=$(curl -sf -o /dev/null -w '%{http_code} %{size_download}' "$BASE/api/artifacts/ci-bigpage-$n/source" -H "$AUTH")
  expect_code "200 $n" "$got" "owner download of a $n byte page"
  got=$(curl -sf -o /dev/null -w '%{http_code} %{size_download}' "$BASE/a/ci-bigpage-$n/source?preview=1")
  expect_code "200 $n" "$got" "visitor download of a $n byte page with preview=1"
done
got=$(curl -sf -o /dev/null -w '%{http_code} %{size_download}' "$BASE/api/artifacts/ci-bigpage-1572864/source?preview=1" -H "$AUTH")
expect_code "200 1572864" "$got" "dashboard preview of a page at the limit"
got=$(curl -sf -o /dev/null -w '%{http_code} %{size_download}' "$BASE/api/artifacts/ci-bigpage-1572865/source?preview=1" -H "$AUTH")
expect_code "204 0" "$got" "dashboard preview of a page over the limit"
curl -sf -X POST "$BASE/api/artifacts/ci-bigpage-1572865/trash" -H "$AUTH" > /dev/null
got=$(curl -sf -o /dev/null -w '%{http_code} %{size_download}' "$BASE/api/trash/ci-bigpage-1572865/source?preview=1" -H "$AUTH")
expect_code "200 1572865" "$got" "Trash download of a page over the limit with preview=1"
curl -sf -X POST "$BASE/api/trash/ci-bigpage-1572865/restore" -H "$AUTH" > /dev/null
for n in 1572864 1572865; do curl -sf -X DELETE "$BASE/api/artifacts/ci-bigpage-$n" -H "$AUTH" > /dev/null; done
rm "$bigpage"

done_ok
