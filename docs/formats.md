# Content formats

How each artifact type is rendered. ([← back to README](../README.md))

## HTML

Served as-is on its own page. No processing.

## Markdown

Rendered server-side (via marked) into a styled page. The original source stays available at `/a/:slug/source`. Markdown renders from its source on every view, so the settings below apply to existing artifacts the next time they load, with no re-publish.

### Mermaid diagrams

A fenced block tagged `mermaid` is drawn as a diagram:

````markdown
```mermaid
flowchart LR
  A[Publish] --> B{Type?}
  B -->|md| C[marked]
  B -->|jsx| D[Babel]
```
````

The drawing happens in the reader's browser, using Mermaid 11 from jsDelivr. The library is only
fetched on pages that have a diagram, so plain Markdown loads nothing extra. Diagrams follow the
page theme, and redraw when the reader flips it with the frame's Appearance control or their OS setting.

If Mermaid cannot parse a block, or the reader has no route to jsDelivr, the block stays on the
page as ordinary code, so nothing is lost. Mermaid runs at its `strict` security level: HTML in
labels is escaped and `click` handlers are switched off.

### Markdown render settings

Four global knobs, set on the dashboard's Settings page or with `PUT /api/config`. The `MD_FONT`,
`MD_WIDTH`, `MD_SIZE` and `MD_THEME` env vars supply the starting values until something is saved:

- `md.font`: `system`, `serif`, or `mono`.
- `md.width`: `narrow` (640px), `normal` (760px), or `wide` (900px).
- `md.size`: `small`, `normal`, or `large` base font size.
- `md.theme`: `auto` (follow the reader's OS), `light`, or `dark` as the starting theme.

Example:

```bash
curl -s -X PUT https://artifacts.example.com/api/config \
  -H "Authorization: Bearer $ARTIFACTS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"md":{"font":"serif","width":"wide","size":"large","theme":"auto"}}'
```

A bad value on any key returns 400; absent keys keep their current value.

When the viewer frame is on, a Markdown artifact gets a light and dark button in the toolbar. A choice that matches the device follows the device again. The choice is saved in that reader's browser and overrides `md.theme` for them only. With the frame off there is no control, and the artifact uses `md.theme` (and the reader's OS when that is `auto`).

## BPMN process maps

Publish a BPMN 2.0 file (`type: "bpmn"`, or any `.bpmn` file through the CLI or the dashboard) and
it gets a viewer page at `/a/{slug}` that draws the process. Readers can drag to pan and scroll to
zoom. The buttons in the corner fit the diagram to the window, zoom in and out, and download it as
SVG or as the `.bpmn` file itself. The SVG always comes out in the light theme, because it is
usually headed for a document or a slide. The diagram follows the reader's theme, and the frame's
Appearance control works on it the same way it does on Markdown. Changing the theme keeps your
zoom and position. It clears any selection and returns you to the main process if you opened a
subprocess. Colours set in the file stay the same.

The original XML stays at `/a/{slug}/source`, so the same file opens in Camunda Modeler, Signavio,
Bizagi or anything else that reads BPMN 2.0.

### Checked on publish

The XML is parsed when it is published, and anything the viewer could not draw is refused with a
`400` that says what is wrong:

- XML that does not parse, or a document that is not `<bpmn:definitions>`.
- Unknown BPMN elements (`<bpmn:taskk>`), duplicate ids, and references to ids that do not exist,
  such as a sequence flow whose `targetRef` names a task that is not there. The first five problems
  are listed in the message.
- A sequence flow missing its `sourceRef` or `targetRef`.
- A file with no process or pool in it.
- Any `<!DOCTYPE>`. The parser never expands entities, so this is about a clear error and not
  about safety, but there is no legitimate reason for a BPMN file to carry one.

Vendor extensions such as `camunda:` and `zeebe:` attributes are kept as they are.

### Layout for files that have none

A BPMN file has two halves: the process itself, and the diagram layout (the `<bpmndi:BPMNDiagram>`
section, which holds the position of every shape and the bend points of every arrow). Modelling
tools always write the layout. People and agents writing XML by hand almost never do, and the
viewer cannot draw a shape it has no position for.

So when a published file has no layout, the server works one out and stores the result. What
`/source` gives back afterwards is the laid-out file, which opens as a finished diagram in any
modeller. A file that already has a layout is stored exactly as it was sent, comments and
formatting included.

The layout runs left to right. It handles:

- Pools and lanes, including lanes inside lanes. Pools are stacked one above the other, and every
  shape is placed inside its lane.
- Lanes with no pool, or several processes with no collaboration. A pool is added for each
  process, named after it, because lanes can only be drawn inside a pool.
- Gateways: the main path stays on one line and the other branches drop below it.
- Loops: a flow back to an earlier step runs underneath the shapes in between.
- Boundary events, on the bottom edge of the task they belong to, with their exception path
  underneath.
- Message flows between pools.

It does not draw text annotations, groups, associations or data objects. They stay in the file, so
a modeller still sees them, but the viewer does not. A sub-process is drawn collapsed, as a single
box. A process with more than 2000 elements is refused rather than laid out; a diagram that size
was drawn in a tool and will have its own layout anyway.

A small example, with no layout section:

```xml
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="defs">
  <bpmn:process id="orders" name="Orders">
    <bpmn:laneSet id="lanes">
      <bpmn:lane id="sales" name="Sales">
        <bpmn:flowNodeRef>start</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>check</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>inStock</bpmn:flowNodeRef>
      </bpmn:lane>
      <bpmn:lane id="warehouse" name="Warehouse">
        <bpmn:flowNodeRef>pick</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>backorder</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>done</bpmn:flowNodeRef>
      </bpmn:lane>
    </bpmn:laneSet>
    <bpmn:startEvent id="start" name="Order received"/>
    <bpmn:task id="check" name="Check stock"/>
    <bpmn:exclusiveGateway id="inStock" name="In stock?"/>
    <bpmn:task id="pick" name="Pick and pack"/>
    <bpmn:task id="backorder" name="Backorder"/>
    <bpmn:endEvent id="done" name="Done"/>
    <bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="check"/>
    <bpmn:sequenceFlow id="f2" sourceRef="check" targetRef="inStock"/>
    <bpmn:sequenceFlow id="f3" name="yes" sourceRef="inStock" targetRef="pick"/>
    <bpmn:sequenceFlow id="f4" name="no" sourceRef="inStock" targetRef="backorder"/>
    <bpmn:sequenceFlow id="f5" sourceRef="pick" targetRef="done"/>
    <bpmn:sequenceFlow id="f6" sourceRef="backorder" targetRef="done"/>
  </bpmn:process>
</bpmn:definitions>
```

### What the reader's browser needs

Dropkiln serves [bpmn-js](https://bpmn.io/toolkit/bpmn-js/) 18.31 with the diagram. The reader
only needs access to the Dropkiln server. The viewer keeps the bpmn.io mark visible in the
bottom corner, as required by its licence.

## JSX/TSX artifacts

Upload a single `.jsx` or `.tsx` file. It can contain several components. Dropkiln opens its
default export, or looks for `App` or a named component when there is no default. A file that
calls `createRoot` at the top level can render itself.

Use regular React imports and TypeScript syntax, including type imports and hook types such as
`useState<number>(0)`. Dropkiln compiles the file on publish and keeps the result with its source.
It compiles older uploads and pinned copies from source when needed. Dropkiln serves React,
React DOM and Tailwind CSS 3.4 from the same address as the page. Tailwind classes work without
a build step, including classes added while the page runs.

On publish, Dropkiln also builds the Tailwind stylesheet for the class names written in the file
and keeps it with the compiled page, so the page opens styled without running Tailwind in the
reader's browser. These pages use Tailwind in the browser instead, as before: a file whose code names
`tailwind` (a config, `tailwind.colors`, `<style type="text/tailwindcss">`; comments do not count), a
file that puts class names together while it runs, such as `` `bg-${color}-500` ``, `'text-' + size`
or `['bg', color, 600].join('-')`, a file over 256 KB, and pages published before this was added.
Values put together for `key`, `id`, `href`, `style` and other attributes that hold no classes, and
dates, times and links, do not count. A class that appears some other way, such as one a library
adds, loads Tailwind in the browser when it first appears. Until Tailwind has styled it, the element
stays hidden, for at most 3 seconds. If Tailwind has not loaded by then, the page drops its stored
stylesheet and shows unstyled until Tailwind arrives, as a page without one would.

```jsx
import { useState } from 'react';
import { Rocket } from 'lucide-react';

export default function Demo() {
  const [n, setN] = useState(0);
  return (
    <button className="m-8 px-4 py-2 rounded bg-blue-600 text-white" onClick={() => setN(n + 1)}>
      <Rocket className="inline w-4 h-4 mr-2" />clicked {n}
    </button>
  );
}
```

Recharts, Lucide React and other package imports still load from esm.sh. Explicit CDN imports
keep their addresses. The API, CLI and MCP tools report the outside URLs mentioned in imports,
including literal dynamic imports. A reader who cannot reach a required library sees a
**Try again** button. Syntax and runtime errors show the source line when available.

A new publish can nest at most 256 levels deep in its syntax tree. Elements, expressions, calls
and parentheses each add levels, so the limit depends on the shape. The numbers move by one or
two with the code around them:

| Nested shape | Deepest publish, about |
| --- | ---: |
| `<div>` elements | 251 |
| `{c && <div>...</div>}` | 83 |
| `{c && (<div>...</div>)}` or `{c ? (<div>...</div>) : null}` | 62 |
| `{items.map((x) => (<div>...</div>))}` | 49 |
| objects | 126 |

The real components measured for this limit used at most 62 levels in all. Pages already stored
keep opening as before.

For a project with local files or aliases such as `@/components/ui/button`, or a page that
exceeds the server's compiler limits, build the site and [publish its output as a zip](#zip-sites).

## PDF

Upload a PDF and it gets a viewer page of its own at `/a/{slug}`, plus two direct links to the
file. The bytes go up base64-encoded in the same `content` field every other type uses:

```bash
curl -s -X POST https://artifacts.example.com/api/artifacts \
  -H "Authorization: Bearer $ARTIFACTS_API_KEY" -H 'Content-Type: application/json' \
  -d "{\"type\":\"pdf\",\"slug\":\"q3-report\",\"content\":\"$(base64 < q3.pdf | tr -d '\n')\"}"
```

The CLI infers the type from the extension, so `artifacts publish q3.pdf` does the same thing, and
the dashboard takes a dropped `.pdf` or a file picked in the New dialog.

Three URLs per artifact:

| URL | What it serves |
|---|---|
| `/a/{slug}` | the viewer page (framed like every other type; `?raw=1` for the bare one) |
| `/a/{slug}/file.pdf` | the PDF itself, `application/pdf`, rendered inline |
| `/a/{slug}/file.pdf?download=1` | the same bytes with `Content-Disposition: attachment` |

`GET /a/{slug}/source` also hands over the file, as an attachment, the way `/source` returns the
uploaded bytes for every other type. Nothing else under the slug resolves: any other sub-path is a
404.

`?download=` takes a truthy value. `?download=1` and `?download=yes` attach; `?download=0`,
`?download=false` and a bare `?download=` render inline like no parameter at all.

Rules:

- The type check is two markers, both at publish time, both a 400. The decoded body has to start
  with the 5 bytes `%PDF-`, and it has to carry `%%EOF` somewhere in its last 1 KB, which is what
  catches a truncated upload: base64 cut short still decodes and still starts with `%PDF-`. Past
  those two the file is taken as given. Nothing here parses the document, so a PDF that is corrupt
  in the middle, encrypted, or built by something that writes broken xref tables publishes fine and
  is the caller's problem.
- Max 7 MB per PDF, measured on the decoded bytes. The publish body parser stops at 10 MB of JSON
  and base64 costs 4 bytes for every 3, so 7 MB of PDF is about 9.33 MB of request. Above roughly
  7.5 MB decoded the body parser answers first, with a `body too large` message that names the
  10 MB request limit rather than the 7 MB PDF cap; the dashboard checks the size before it
  uploads for that reason.
- A `PUT` of a PDF has to name `type` (`"pdf"` to send new bytes, another type to convert it).
  Omitting `type` on any other artifact rewrites it as html; on a PDF that would delete bytes
  nothing can rebuild, so it is refused instead. `PUT` with no `pdf` field keeps the stored viewer
  settings; `{"pdf": null}` clears them.
- A `data:application/pdf;base64,` prefix and the line breaks `base64` writes are both accepted, so
  a browser's `FileReader.readAsDataURL` output goes straight in.
- Everything else works the same as any other type: rename, tags, project, expiry, visibility,
  disable, duplicate, QR codes, link previews.

### The viewer, and what it does not do

The viewer page is a thin shell: a toolbar with Open and Download, and an `<object>` that points at
`/a/{slug}/file.pdf`. The rendering is the browser's own PDF viewer, which is where the page
controls come from (page navigation, zoom, rotate, print, save).

This is a deliberate v1. Bundling [pdf.js](https://mozilla.github.io/pdf.js/) would mean vendoring
about 1.7 MB of minified JavaScript into a repo with no build step, plus a hand-written toolbar to
replace the one the browser already ships. The tradeoff is that the toolbar looks different in
Chrome, Firefox and Safari, and that a browser with no built-in PDF viewer shows nothing.

For that last case the `<object>` carries fallback content: a line of text and the same Open and
Download links. A browser that refuses `application/pdf` outright shows it on its own. A browser
that accepts the type, takes the space and then paints nothing never reaches the children, so the
shell also watches for that: if the `<object>` has not fired its load event 1.5 seconds after the
page finishes loading, the script moves the fallback out of the object and drops the object. That
covers the blank-frame case measured in headless WebKit, and the one Chrome on Android has shown
historically. Which browsers land where is not something this repo has measured across the field,
so treat the fallback as the safety net rather than a list.

### Viewer controls

Two per-artifact settings, both on the `pdf` field of `POST` / `PUT` / `PATCH`, on the file's page in the
dashboard (PDF view and Download), and on the CLI (`artifacts pdf <slug> <setting>`):

- **`mode`**: `standard` (the default), `presentation`, or `minimal`.
- **`download`**: `true` (the default) or `false`.

```bash
curl -s -X PATCH https://artifacts.example.com/api/artifacts/q3-report \
  -H "Authorization: Bearer $ARTIFACTS_API_KEY" -H 'Content-Type: application/json' \
  -d '{"pdf":{"mode":"presentation","download":false}}'
```

A patch naming one key leaves the other alone. `{"pdf": null}` hands the artifact back to both
defaults, the way `{"frame": null}` does. A value the server does not understand, and an unknown
key, are both a `400` rather than a silent drop. So is `pdf` on an artifact that is not a pdf:
there is no viewer page for it to apply to.

The three modes:

| Mode | The page |
|---|---|
| `standard` | Our toolbar (title, Open, Download) above the document, browser controls untouched. Inside the viewer frame this toolbar is dropped: see below. |
| `presentation` | A whole page at a time on a dark backdrop, with a Full screen button in the toolbar. The browser's side panel is asked to go; its toolbar stays, because that toolbar is the page counter of a multi-page deck (Chromium draws a typeable page field and the total, no prev/next buttons). Chrome hides it in full screen, which is where a deck is read. |
| `minimal` | The document, edge to edge. No toolbar of ours; the browser's is left alone, because with ours gone it is the only way left to reach the file. |

Which of them hides the browser's own controls comes down to `download: false`, which asks in
every mode (the next section covers that half). `presentation` asks only for the side panel to go.
So `standard` with downloads off is the document alone, and `minimal` with downloads on still has
the browser's toolbar over it.

**Presentation with downloads off has no page counter.** Hiding the file works by asking the
browser's toolbar to go, and that toolbar is also the page counter. There is no way to keep one
and not the other: an `<object>` holding a PDF exposes no current page to the
page around it, and reassigning its `data` to jump to `#page=N` blanks the viewer in Chromium
rather than moving it. A reader in that combination still moves with the arrow keys and the
scroll wheel. If page navigation matters more than the buttons, leave `download` on.

A bar of ours with nothing in it is never drawn. `standard` with downloads off has no buttons left,
and inside the viewer frame the title is already in the frame's own bar, so the mode renders the
document with no bar rather than an empty strip.

**Inside the viewer frame, `standard` drops our toolbar entirely.** Framed, a PDF used to arrive
under three stacked bars: the frame's own (44px), ours (44px) and the browser's PDF toolbar
(56px), about 144px at 1200px wide before the document started. Ours was the one earning least.
Its title is already blank there, because the frame's bar above says the same words, so what was
left was Open and Download over a browser toolbar that already carries download and print. It now
goes, and the framed view is two bars, about 100px.

Nothing is taken away. Unframed (`?raw=1`, or the frame off) our bar is the only one there is and
it renders in full. `presentation` keeps its bar framed or not, because the Full screen button
lives nowhere else, so a framed deck still arrives under the whole three bar stack: the frame's
44px, ours 44px and the browser's 56px, the same 144px `standard` no longer pays. `minimal` never
had one. And a browser that refuses to render the PDF still
gets Open and Download from the fallback in the middle of the page.

An artifact with both defaults stores nothing at all, so `GET /api/artifacts` shows a `pdf` field
only on an artifact somebody configured.

### What "disable download" actually does

**It is not protection.** With `download: false` the viewer page drops its Open and Download
buttons and the embedded file's URL asks the browser to hide its own toolbar. That is the whole
mechanism, and it stops a reader who clicks. It stops nobody else:

- `https://artifacts.example.com/a/{slug}/file.pdf` still answers with the bytes, and so does
  `/a/{slug}/source`. Both are in the page source of the viewer, and the viewer is the only reason
  the reader had a URL to begin with.
- The `#toolbar=0` hint is an old Acrobat open parameter. Chrome's built-in viewer reads it;
  Firefox and Safari ignore it, so their own toolbars, download button and print button included,
  are still there.
- Any browser can print or save a page it has rendered.

Use it to keep a viewer on the page rather than in a downloads folder. Do not use it on a document
that would hurt you if a reader kept a copy: if the reader can see it, the reader has it. The
protection that does exist here is [visibility](api.md#visibility), which decides who reaches the
artifact at all.

## Pictures

PNG, JPEG, WebP and GIF use `type=image`. Send the picture as the request body.

```bash
curl "https://artifacts.example.com/api/artifacts?type=image&slug=poster" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/octet-stream" \
  --data-binary @poster.png
```

The API still accepts [base64 in JSON](api.md#uploading-a-picture-or-pdf-as-bytes).
Use `artifacts publish poster.png` from a terminal, or drop, choose or paste the picture in the dashboard.

| URL | What it serves |
| --- | --- |
| `/a/{slug}` | the picture on its own page, whole at first. A tap or a press shows it at full size, and again shows it whole. On a phone two fingers zoom |
| `/a/{slug}/file.png` | the picture itself, with the ending of its kind: `png`, `jpg`, `webp` or `gif`. `?download=1` sends it as an attachment |

Once your browser knows the size of a large picture, you can zoom in on the parts you can see.
The rest of the picture keeps loading.

HEIC, the format of iPhone photos, is not a type here. When the browser of the dashboard can draw it, as Safari can, a HEIC photo
that you drop, choose or paste is made a JPEG before it is sent, turned right and within the size limit, and the result says
`Saved as a JPEG.` The JPEG carries no location. In other browsers, and in the API, CLI and MCP, save it as a JPEG yourself.

### What is checked and changed

- The first bytes decide the kind. The file name and the `Content-Type` of a request count for nothing. What does not start as one
  of the four is refused.
- SVG is not taken, because it can carry scripts. Put it in a page.
- Up to 7 MB, or `UPLOAD_MAX_MB` when that is less.
- Up to 100 megapixels, read from the header and from every frame, so that no browser is asked to decode more.
- A file that is cut off or cannot be read is refused.
- Where a photo was taken is removed from JPEG, PNG and WebP: the GPS part of EXIF, the XMP part when it holds GPS values or a
  latitude or longitude, comments that do, and a PNG text field named for a place, such as `Location`. The picture is not encoded
  again. Rotation, colour profile and copyright stay. EXIF that cannot be read is removed whole, apart from the rotation.
- Maker notes, the part of EXIF that a camera maker lays out in its own way, are removed. So is Photoshop data that carries EXIF or
  XMP of its own.
- What follows the picture in the file is cut off, such as the video of a motion photo or the extra picture that some phones add for
  HDR screens. Blocks that no viewer draws from, such as data of other programs, are left out too.
- The answer has `"note": "We removed where this photo was taken."` when a place was removed, or may have been in something that
  was removed without being read. When a caption field still names a town or a country, the note is
  `"We removed the exact place from this photo. Its caption still names a town or country."` instead, and the caption stays.
- What a person wrote into a caption, a comment or a text field is theirs. Coordinates in the common spellings are removed. When
  what stays holds digits that may be coordinates, the note says `"... Its caption may still name the place."`
- A file of more than 50,000 blocks, or more than 8 EXIF blocks, is refused.

This holds for a picture published on its own: a photo inside a ZIP site or an HTML page keeps its location.

A place written in words stays, such as a town in a caption field, and so do bare numbers in a caption. So does a place that you can
see in the picture.

The stored file is served with its exact `Content-Type`, `X-Content-Type-Options: nosniff` and a `sandbox` content policy.

### What the picture shows

Somebody who cannot see the picture hears "Picture without a description" and the title, until you write what it shows: after
publishing, on the file's page under **What does the picture show?**, or as `alt` with the upload or a `PATCH`, up to 300 characters. What you wrote stays when you publish a
new picture or bring a version back, and the answer's `note` says so.

### Cards

A card shows the picture itself while it is 400 KB or less and at most 8 megapixels. For a larger one the dashboard draws a small copy in your browser, when
you publish it there or open the file's page. Until then its card shows that it is a picture.

A `PUT` of a picture has to name `type`, as for a PDF.

## Zip sites

A zipped static project (HTML + CSS + JS + images) served under `/a/{slug}/`. Upload via the web UI (drop a `.zip`), the [CLI](cli.md) (`artifacts deploy ./dir`), or the [zip endpoint](api.md#zip-sites-multi-file-static-projects) — validation rules and limits are documented there.

### Custom not-found page

Put a `404.html` at the root of the zip and any miss under `/a/{slug}/` serves it with a 404
status: a missing file, a missing directory, a directory with no `index.html`. Without one, a miss is the branded 404
card for a browser navigation and a plain-text `not found` for an asset read or a script. The page is served the same way as the rest of the site, so relative
asset URLs inside it resolve against `/a/{slug}/`. Most static site generators already emit a
`404.html`, so this needs no extra work for an Astro or Eleventy build.

<img src="screenshot-zip-404.png" alt="A zip site's own 404.html served for a missing path" width="700">

Two things it does not change. A locked artifact (private, or password with no unlock cookie)
still returns the standard artifact-not-found page for every path, so `404.html` never becomes a
way to tell a private site apart from one that does not exist. And a request for `/a/{slug}/404.html`
itself is an ordinary file read: 200, not 404.

### Static framework builds (Astro, Vite, etc.)

Output from static site generators drops straight into the zip endpoint — an Astro `astro build` (or Vite/Eleventy/etc.) `dist/` folder is just HTML + CSS + JS. The one thing to watch: because sites are served under the `/a/{slug}/` **subpath**, a build that emits **root-absolute** asset URLs (`/_astro/app.css`, `/assets/index.js`) will 404 — those resolve to the domain root, not the artifact. Build with the framework's base/subpath option set to `/a/{slug}/`:

- **Astro** — `base: '/a/{slug}/'` in `astro.config.mjs`
- **Vite** — `base: '/a/{slug}/'` in `vite.config.js`
- **Next.js** (`next export`) — `basePath` + `assetPrefix` of `/a/{slug}/`

The slug you build for must match the slug you deploy to. See [`examples/astro-demo`](../examples/astro-demo) for a working Astro project.

### Flutter web (SPA)

A `flutter build web` output hosts as a zip site, but Flutter needs a bit more than a base path
because its engine pulls resources from Google CDNs by default. Build it **self-contained**:

- **Base href** — `flutter build web --base-href /a/{slug}/` (same subpath rule as above).
- **Local engine** — add `--no-web-resources-cdn` so CanvasKit/skwasm is served from the artifact
  rather than `gstatic.com` (which the artifact [CSP](../SECURITY.md) blocks).
- **Bundled font** — bundle a text font and set it as the app's default `fontFamily`, so the engine
  doesn't fetch its Roboto fallback from Google Fonts.

Use Flutter's default **hash** routing (`/#/…`); deep links then need no server-side SPA fallback.

The zip validator accepts Flutter's build artifacts (`AssetManifest.bin`, `NOTICES`, `*.frag`
shaders, `*.js.symbols`, the local `canvaskit/` wasm). See [`examples/flutter-demo`](../examples/flutter-demo)
for a working, fully self-contained Flutter web app.

> **Full-screen apps and the viewer frame:** by default artifacts render inside the viewer frame
> (below). A full-page app like Flutter runs fine inside the frame's iframe, but if you want it
> edge-to-edge, append `?raw=1` to the URL (`&raw=1` if it already has `?k=…`) or turn the frame off for
> that artifact (`artifacts frame <slug> off`).

## App builds (APK, AAB, IPA)

Upload an Android or iOS build and it gets an install page at `/a/{slug}`. The page is for testers:
whoever opens the link on a phone can install the build from there.

The build goes up as the raw file, on its own endpoint, because release builds run from 20 MB to a
few hundred:

```bash
curl -s -X POST "https://artifacts.example.com/api/artifacts/app?slug=kiln-beta&visibility=private" \
  -H "Authorization: Bearer $ARTIFACTS_API_KEY" --data-binary @Kiln.ipa
```

```json
{"slug":"kiln-beta","url":"https://artifacts.example.com/a/kiln-beta?k=…","type":"ipa",
 "visibility":"private","app":{"name":"Kiln","id":"com.example.kiln","version":"2.3.1","build":"42","size":42992811}}
```

The CLI routes app builds there on its own (`artifacts publish Kiln.ipa`), and the
dashboard takes a dropped file or one picked from the New form, with an upload percentage while it
goes up. These routes read their options from the query string, so for a password build (and a
password zip site) the dashboard uploads it as private and sets the password with a `PATCH`
straight after: a password in a URL ends up in proxy and tunnel logs.

### Desktop packages

| System | Extension | Format check |
|---|---|---|
| macOS | `.dmg` | UDIF disk image trailer |
| macOS | `.pkg` | Flat XAR package header |
| Windows | `.msix` | ZIP with AppxManifest.xml, AppxBlockMap.xml and [Content_Types].xml |
| Debian or Ubuntu | `.deb` | ar archive with a debian-binary 2.0 header |

```bash
artifacts publish Kiln-1.0.dmg --slug kiln-mac
artifacts update kiln-mac Kiln-2.0.dmg
```

The CLI uses the file name without its extension as the title. In this example,
the title changes to `Kiln-2.0` and the download becomes `Kiln-2.0.dmg`. Restore the first
build and both names go back to 1.0. A title you set in the dashboard or with `--title`
stays through updates and restores.

With REST, send `filename` on each upload. Without it, as with an older CLI, an automatic title
stays as it is. Older records have no source file name, so Dropkiln keeps their titles. To start using
file names on the next update, send `?title=&filename=Kiln-2.0.dmg` with the new build.

A download address with another file name and the same type, such as one from an older version, leads
to the current build under its own name. That
keeps saved links working. A page left open during an update [does not hand out the new build](#when-another-build-takes-its-place).

The download page shows the title, target system, size and SHA-256. Dropkiln checks the container format. It does not run the installer or verify its signature.

### What the server reads from a mobile build

The type comes from what is inside the archive, not from the file name:

| Type | How it is recognised | Where the details come from |
|---|---|---|
| `ipa` | `Payload/<App>.app/Info.plist` | `Info.plist` (binary or XML) and `embedded.mobileprovision` |
| `apk` | `AndroidManifest.xml` at the root | the binary XML manifest |
| `aab` | `base/manifest/AndroidManifest.xml` | the protobuf manifest that aapt2 writes into a bundle |

From those it stores the app name, the bundle id or package name, the version and build number,
the minimum OS, the file size and a SHA-256 of the file. For an IPA it also reads the provisioning
profile: which kind it is, the team ID, the expiry date and how many devices it lists. The team
name is left out, because for a solo developer it is a legal name on a page anyone with the link
can open. The device
UDIDs themselves are not stored. An Android build marked `debuggable` says so on the page.

Everything is read once, at upload, into the artifact's record. The page renders from that record,
so viewing it never opens the archive. A `?type=` on the upload is optional; when it is sent and
the file is a different kind of build, the upload is a `400` that names both.

An IPA's name is `CFBundleDisplayName`, then `CFBundleName`, then the `.app` folder's name. An
Android build's name is its `android:label` when that is plain text. A label that points at a
string resource is not resolved, because that means reading `resources.arsc`, so those builds show
the artifact title instead: the slug, unless you set one.

### The install page

Tester notes for the buttons

- After you tap Install on iOS, confirm the prompt and check the Home Screen for progress.
- For downloads up to 200 MB, supported browsers show the percentage while the page is open. Keep the page open until the browser offers the file. Cancel download stops it and saves nothing. Use Try again if the save prompt did not open.
- On iOS, for larger builds and in browsers without progress support, check the browser’s downloads.

The page also shows:

- **Release notes**, above the buttons, when the build has them. See [Release notes](#release-notes).
- **New build available**, when this browser downloaded a different build from the same link. The
  record stays in that browser. It says "requested" for iOS installs, because iOS does not report
  whether the prompt was accepted. If the version number is lower, the page says the link now has
  an older build.
- **Share**, in browsers with a share sheet. On a private build the link carries a key. For a
  visitor, that key lasts as long as their own access, up to 7 days.
- **Copy** next to each SHA-256.

Mobile builds have three views. The server guesses which from the User-Agent so the first paint is
right, and a few lines of script on the page fix the one case it gets wrong: an iPad in its default
desktop mode reports itself as a Mac.

- **iPhone and iPad, IPA**: an Install button (`itms-services://`). After the tap, the steps that
  match the profile: Developer Mode for an Ad Hoc or Development build, trusting the developer in
  VPN & Device Management for an Enterprise one. Ad Hoc and Development builds also say how many
  devices the profile lists, since only those devices can install it.
- **Android, APK**: a Download button, then where to find the file, the "install unknown apps"
  prompt and the Install tap. A build signed with a different key than the copy already installed
  will not update it, and the page says so.
- **A computer**: a QR code that opens the page on a phone, and a plain download link. The code
  carries the same link as Share for a private build, and the bare
  link for a password build, so the phone asks for the password.
- **Any device, AAB**: the page offers a signed universal APK when
  [conversion is enabled](deploy.md#universal-apk-conversion). The original bundle stays available.
  If there is no APK, download the bundle and run the page's `bundletool` commands in the folder
  where you saved it. The commands use the download name. The universal APK includes dynamic
  feature modules configured for fusing.

An IPA that cannot install from a link shows the reason in place of the button:

| Situation | What the page says to do |
|---|---|
| Signed for the App Store (no device list, not Enterprise) | Export again with an Ad Hoc, Development or Enterprise profile, or use TestFlight |
| No provisioning profile | Export with one of those profiles |
| Profile damaged | Export the build again |
| Profile expired | Rebuild with a current profile |
| `BASE_URL`, or `CONTENT_URL` if you set it, is `http://` | Serve the host over HTTPS: iOS refuses a manifest or IPA over plain HTTP |

A profile that expires within 14 days gets a warning under the button.

#### When another build takes its place

The download and install links on the page name the build it shows. When another build goes up while
the page is open, those links bring the build on the page or fail. They never bring the other one.
Reload the page to get the new build. A script can tell the two apart by the `X-Artifact-Build` header
on the page and its files.

### URLs

| URL | What it serves |
|---|---|
| `/a/{slug}` | the install page |
| `/a/{slug}/{Name}-{version}.{ext}` | the mobile build, with the version when available |
| `/a/{slug}/{Title}.{ext}` | the desktop package, with the slug as a fallback |
| `/a/{slug}/app.{ext}` | the same file at a name that never changes, for scripts |
| `/a/{slug}/universal.apk` | AAB only, when conversion is enabled at upload |
| `/a/{slug}/manifest.plist` | IPA only: the manifest iOS fetches after an Install tap |
| `/a/{slug}/source` | the build, the same as every other type's `/source` |

The download name keeps to letters, digits, `.`, `_` and `-`. A download name of an earlier build, with the
same extension, redirects to the current one. Anything else under the slug is a 404.

The install page adds `?build=` to its own requests for the file. If the link has another build by then, the
answer is a 404 and the tester has to reload the page. A copied link has no `build` and always brings the current build.

### Private and password builds

iOS does not fetch the manifest or the IPA from Safari. After the Install tap, a system process
fetches both, and it carries none of Safari's cookies. Android download managers can do the same
with an APK. So on a `private` or `password` build, every file link on the page carries an install
token, `?t=…`.

- The token opens the build's files (the build and `manifest.plist`) and nothing else: not the
  page, not `/source`, not another slug.
- It is minted each time the page is viewed, by someone who got past the gate, and lasts 6 hours.
- It binds the slug and the link epoch, so **Rotate link** revokes it along with every capability
  link and unlock cookie.
- It is a different parameter from `?k=` on purpose. A `?k=` link is exchanged for a cookie with a
  302, which an install process would follow into a 404.

### A new build on the same link

`PUT /api/artifacts/{slug}/app` swaps the build and keeps the slug, link, visibility, tags,
project and title (an [automatic title](#desktop-packages) follows the file). The page shows the new version on the next
view. From the CLI that is `artifacts update kiln-beta Kiln.ipa`, and the file's page in the dashboard
has **Upload new build**.

### Refuse a build that cannot install

A new build takes the place of one that testers can install, even when the new one cannot install.
Turn this check on to keep the current build in that case. It is off by default, so you can still
store any build.

- REST: send the build to `POST /api/artifacts/app/installable` or `PUT /api/artifacts/{slug}/app/installable`.
- CLI: `artifacts update kiln-beta Kiln.ipa --require-installable`. `publish` takes it too.

| Build | Refused when |
|---|---|
| IPA | The profile is missing, damaged, expired or for the App Store, or `BASE_URL` is `http://`. With `CONTENT_URL` set, that address counts instead. The install page [says the same](#the-install-page). A server on plain HTTP refuses every IPA. |
| AAB | No APK came out of it: [conversion](deploy.md#universal-apk-conversion) is off, failed or timed out. |
| APK, DMG, PKG, MSIX, DEB | Never. There is nothing to check beyond the file format, which every upload goes through. The response says `not_checked` and the CLI prints a warning. |

The check reads the new file before the server stores anything. After a refusal, the current build,
its release notes, its dates and its version history are as they were.

A build that gets through can still fail on a phone. The server does not check the signature, the
devices in a profile against your testers, the profiles of app extensions, or the OS version on their
phones. It does not compare platforms either: an APK or a DMG can replace an IPA, and testers on
iPhone then have nothing to install. A profile can also
expire after the upload. Restoring an earlier build from version history skips the check.

### Release notes

Release notes are plain text, up to 4,000 characters. Line breaks are kept and markup is shown as
typed. Add them in the dashboard when you publish or upload a build, or edit them later in Details.
From the CLI:

```bash
artifacts update kiln-beta Kiln.ipa --notes "Fixes sign-in after a password reset"
```

Notes belong to one build. An upload without notes clears the old ones. Restoring an earlier build
from version history brings its notes back.

### Changing the kind of build

The new build can be a different kind (an APK in place of an IPA); the old file is deleted. A page
or a site cannot be turned into an app build this way, and an app build cannot be overwritten by a
JSON `PUT` that leaves out `type`, because the build could not be rebuilt from anything the caller
sent. Both are a `400`.

### Size

The cap is `APP_MAX_MB`, 200 by default. The whole file is held in memory while it is checked, so
the cap is also what one upload can cost in RAM. Two limits outside this server are worth knowing:

- Cloudflare's Free and Pro plans refuse request bodies over 100 MB. A tunnel or proxied DNS record
  in front of the host applies that limit before the upload reaches the server.
- The `git`, `postgres` and `sqlite` backends store every byte of every build, and git keeps old
  ones in history. Builds of this size belong on `local` or `s3`.

### What hosting builds costs you

- Anyone with a publish key can put an installable binary on your domain. Browser download
  protection and mail filters judge a domain partly by what it serves, so a key that leaks can get
  the domain flagged. Give CI its own key, scoped to `publish`, and revoke it when the pipeline is
  retired.
- The server reads the build's manifest and does not check its signature. The phone does that at
  install time. A tampered build fails there, not at upload.
- An installable build of an unreleased app is the kind of file that leaks. New artifacts are
  `private` by default; keep builds that way unless a public link is the point.

## Redirects

`type: "redirect"` turns a slug into a short link. The content is the target URL, and a visit answers a real HTTP 301 with the target in `Location`. Nothing is rendered, so there is no page to view and no JavaScript bounce.

```bash
curl -X POST https://artifacts.example.com/api/artifacts \
  -H "Authorization: Bearer $ARTIFACTS_API_KEY" -H 'Content-Type: application/json' \
  -d '{"type":"redirect","content":"https://example.com/pricing","slug":"pricing"}'
```

The dashboard publishes one too: the New dialog's **Shortlink** tab takes a single target URL, and
pasting a lone URL on the Paste tab switches there. There is no Frame control, because a redirect
answers with a `Location` header and never reaches the viewer frame. The tab starts on **Public**,
because a shortlink is usually printed or turned into a QR code, and a private one's key link
stops working after 30 days. Pick Private and the dialog says so. A title gives the shortlink its
slug, the way a paste's heading does.

<img src="screenshot-redirect-compose.png" alt="The New file dialog on its Shortlink tab, with a target URL field and no frame control" width="700">

Rules:

- The target must be an absolute `http://` or `https://` URL. Anything else is a 400 at publish time, so a `javascript:` or `data:` target can never reach a viewer's browser.
- The target cannot point back at the slug being published. That link answers its own 301, so a visitor's browser hops until it gives up on an error page, and only the publisher can fix it. Refused on `POST`, on a `PUT` that repoints the slug, on a `POST /api/artifacts/:slug/duplicate` that copies a hop onto the slug it points at, and on a `PATCH` that renames a redirect onto the slug it already targets. "Points back" means this server's own `/a/<slug>` on the `BASE_URL` host, either scheme, either case, with or without a trailing slash, a trailing dot on the host, or a query.

  This check catches the typo, not the attacker. It only fires when the target spells the server the way `BASE_URL` spells it, so a deploy that never set `BASE_URL` is comparing against the default `http://localhost:<port>` and no real target ever matches: the check is off. Any other name or IP that reaches the same server walks past it, and so do two artifacts pointing at each other and a target on another host that redirects back here (both need a lookup a single publish does not have). Anyone who wants a loop can still publish one. Someone who pasted the wrong URL gets told.
- The target cannot carry a username or password. A redirect is a public hop: the credentials would show in the dashboard row, come back from the list API to every `read` key, and reach the target host from anyone who follows the link. A target already stored with credentials keeps redirecting, so an upgrade takes nothing off the air.
- The stored target is the normalized URL, not the bytes you sent: surrounding whitespace goes, the scheme and host lowercase, and everything else percent-encodes. The 2048-character cap is measured on that normalized value.
- The response carries `Cache-Control: no-store`. A browser would otherwise pin a 301 for good and strand returning visitors on the old target, so `no-store` is what makes repointing the slug with a `PUT` take effect on the next visit.
- Repointing a redirect with a `PUT` keeps it a redirect. `type: "redirect"` is optional there.
- Redirects skip the viewer frame, and `?raw=1` does not change that. `GET /a/:slug/source` returns the stored target as plain text.
- The 301 carries `Referrer-Policy: no-referrer`, so the target never learns which slug sent the visitor. That also keeps a `?k=` capability token out of the referrer on the hop.
- Visibility works the same as every other type. A private redirect with no capability link answers 404 on every path and never sends `Location`.
- Search engines do not follow these. Every response from the server carries `X-Robots-Tag: noindex, nofollow`, which is the same rule that keeps artifacts out of search results.

Each redirect row in the list shows where it points, under the slug, and the row's menu has an
Edit target action that repoints the slug. The target is carried in the list payload as `target`,
alongside `type` and `slug`.

`meta.json` is what the 301 follows. The target is stored twice, in `meta.target` and in the
artifact's `source.url` body, written by the same call as two separate writes; `meta.json` goes last
and is the commit marker, so letting it decide keeps the row and the `Location` header from
disagreeing after two concurrent writes to one slug. A redirect published before `meta.target`
existed falls back to its `source.url` and shows no target on its card until its next `PUT`.

<img src="screenshot-redirect-rows.png" alt="Two redirect cards on the dashboard desk, each showing the URL it points at" width="700">

### What a redirect artifact costs you

Publishing one turns your domain into an open redirector for that slug. Anyone who can reach the slug goes wherever the target points, and only a key holder can set the target, but two consequences follow:

- Your domain stops being safe to put in anyone's URL allowlist. OAuth `redirect_uri` prefix checks, SSO return-URL filters, and mail or proxy link filters that trust the whole domain can all be walked through a redirect artifact.
- A phishing link can wear your domain. The slug is unguessable, so the link has to leak or be handed out first, but once it is out it looks like you.

The server never fetches the target. A target on `localhost`, a private range, or `169.254.169.254` only reaches whoever clicks the link, so there is no server-side request forgery here.

`GET /api/keys` carries a `redirects` count per managed key, so you can see how many hops each key has minted and spot one that has started doing something it was not made for. The count is of stored redirects: a delete takes one off it, a `PUT` that repoints a slug is the same hop rather than a new one, and a duplicate is a new hop billed to the key that made the copy. Disabled and expired redirects still count, because the record is still there and is one `PATCH` away from serving again. Redirects published with the bootstrap `ARTIFACTS_API_KEY` or from a dashboard session are in nobody's count, because neither names a key, and a `PUT` from either one leaves the original key's name on the record rather than clearing it. Nothing is capped: a cap changes what an existing key is allowed to do, which is your call to make, and the count is what tells you to make it.

## Preview images

Every type can carry a preview image, the picture the dashboard shows on its card: upload a PNG,
JPEG or WebP, or let the server screenshot html, jsx, tsx, md, bpmn and zip artifacts itself when
`PREVIEW_CHROMIUM` is set. pdf, redirect and app builds take an upload only. This is separate
from the link preview below. Routes and rules in [preview images](api.md#preview-images).

## Link previews

Two optional fields decide what a chat app shows when someone pastes an artifact link:
`description` (one line, max 300 chars) and `ogImage` (an absolute `http(s)` URL, another
artifact's URL included). Set them on `POST` / `PUT` / `PATCH`, on the zip endpoint's query
string, from the row menu in the dashboard ("Description…" and "Preview image…"), or with the
`description` and `ogImage` arguments on the `publish_artifact` and `update_artifact` MCP tools.

With a product name set, the preview names it as the sender, and it is the description when the
file has none. A password page's preview names the sender and never the file.

A **public picture** is its own preview when you set no `ogImage`: the small copy the dashboard drew of it
(at `/a/{slug}/card.jpg`), or else the file itself while it is under 300 KB and at most 8 megapixels. With
neither, the preview has no picture of it, as before. The tags give its width, height, type and what it shows.
A private, password, turned off or ended picture is never named, and `card` answers `404` for it. A picture
that stops being public stops at once on this server. A chat app can keep the copy it already fetched.

The tags land in the pages the server builds per request:

- The **viewer frame**, which is what a top-level visit to `/a/<slug>` gets while frames are on.
  This covers every type, html included.
- The **markdown render**, so an md artifact carries them with the frame off too.
- The **pdf viewer page**, which is what `/a/<slug>` serves for a pdf whether or not the frame is
  on, so a pdf carries them with the frame off too.

They do not land anywhere else, and that is deliberate. An `html` artifact is served as-is, and a
`jsx` artifact's page is baked at publish time, so writing tags into either means editing bytes the
author wrote and re-editing them on the next metadata change. `?raw=1` on an html, jsx or zip
artifact returns what was uploaded, tags included in neither. An md artifact is the exception: it
renders through the same shell either way, so `?raw=1` carries the tags too. What always returns the
bytes as uploaded is `GET /a/:slug/source`.

Two consequences worth knowing before you set the fields:

- **An html, jsx, tsx or zip artifact needs the frame.** With `frame:false` on the artifact, or
  `FRAME_ENABLED=false` on the server, nothing wraps those types and no preview tag renders
  anywhere. The fields still store and still list. md and pdf carry them with no frame; those
  four do not.

  Rather than splice tags into a document its author wrote, every surface that sets a preview
  says when it will not show. The dashboard's "Description…" and "Preview image…" dialogs read
  the artifact's own frame setting and the global pair, and say the frame is off for this one
  when it is. `artifacts preview`, `artifacts publish` and `artifacts deploy` print a
  `warning:` line to stderr after setting a preview that nothing will render. The API and the
  MCP tools still accept the fields and still report them as set.
- **A redirect stores them and renders nothing**, because it answers `301` with no page at all.
  Same shape as the `frame` field on a redirect, which is also stored and never used. The dashboard
  hides both items on a redirect row; the API and the MCP tools take them without complaint.

Rendered per request, so an edit shows up on the next view with nothing to rebuild. What gets
written:

```html
<meta name="description" content="...">          <!-- only with a description -->
<meta property="og:title" content="...">          <!-- the title, or the slug -->
<meta property="og:url" content="...">            <!-- the permanent /a/<slug> link -->
<meta property="og:type" content="website">
<meta property="og:description" content="...">    <!-- only with a description -->
<meta property="og:image" content="...">          <!-- only with an image -->
<meta name="twitter:card" content="summary">      <!-- summary_large_image with an image -->
```

`og:url` is the permanent link, never a `?k=` capability link: an unfurl outlives the message it
appeared in, and a capability token expires and can be revoked. A locked artifact leaks nothing
either way, because the visibility gate runs before any page is built, so an unfurler holding no
token gets the same `404` a stranger gets.

None of this makes an artifact searchable. Every response still carries
`X-Robots-Tag: noindex, nofollow`, and both shells still carry `<meta name="robots" content="noindex, nofollow">`.
The fields are for the preview card in a chat window, not for a search result.

## Viewer frame

Every type above except redirects and app builds can render inside a slim top **frame** (a toolbar with the title, a copy-link button, and a hide toggle), with the artifact itself isolated in an iframe. Toggle it globally from the web UI's **Settings** panel (or `artifacts config`), and override it per artifact (`artifacts frame <slug> on|off|default`). Append `?raw=1` to a URL to view the artifact with no frame, or `&raw=1` if it already has `?k=…`. Full behavior in [docs/api.md](api.md#viewer-frame).
