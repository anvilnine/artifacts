# Adding a file format

A format is something a person or an agent publishes, such as Markdown or a BPMN process map. It gets
an address, a viewer page and a download of the original. Open an
[issue](../CONTRIBUTING.md#before-you-start) first, because a format is a feature and often needs a
package.

The worked example is BPMN. It is a text format with a check on publish and a viewer in the browser.

This guide is for a text format. A binary one arrives another way: see how `pdf` sends base64 and how
app builds upload raw bytes.

## Rules a format has to keep

- **The server needs nobody.** Publishing and viewing work with no outside service. Serve the
  viewer's script and styles from this server, as [lib/viewer-assets.js](../lib/viewer-assets.js)
  does for BPMN. [test/offline.test.js](../test/offline.test.js) refuses an outside call by the
  server. It cannot see what a browser loads, so check that yourself.
- **The content is hostile.** Escape everything that reaches the page, and bound the work a file can
  cause. BPMN refuses a `DOCTYPE` and caps how many shapes it will lay out.
- **A refusal helps.** Answer 400 and name what is wrong with the file.

## Steps

### Store and check

1. Add the type and the extension of its source to `SOURCE_EXT` in
   [lib/artifact-files.js](../lib/artifact-files.js). This adds it to the types a publish accepts, to
   `ALLOWED_TYPES` and to the pages for agents.
2. Write the check in `lib/<type>.js`. `prepareBpmn` in [lib/bpmn.js](../lib/bpmn.js) reads the XML,
   refuses what cannot be drawn and adds a layout when the file has none.
3. Call it in `server.js`, where the body is prepared before it is stored. Search for
   `type === 'bpmn'`. Load a heavy package inside the function, and add its name to the
   `import.meta.resolve` list near the top of `server.js`.

### Show

4. Add the viewer in `shells/<type>.html` and a build function such as `buildBpmnHtml` in
   `server.js`. Put text inside a script tag with `JSON.stringify(...)` and `<` escaped, as that
   function does.
5. In `server.js`, add the type to the list that reads the source in `GET /a/:slug`, add its branch
   below, and add it to the `switch` that draws a pinned copy. If the viewer has a light and
   dark button, add the type to `THEME_BTN` too. Search for `'bpmn'`.

### Lists of types that are kept by hand

Search for `bpmn` to see each one. Decide for each whether your type belongs.

| Where | What it controls |
| --- | --- |
| `lib/pins.js`, `public/dashboard/changes.js` | Asking for an answer |
| `lib/preview.js`, `public/dashboard/base.js` | Automatic preview images |
| `lib/social.js`, `public/dashboard/base.js` | Where a link preview shows |
| `lib/palette-query.js` | Search in the command palette |
| `server.js`: both `z.enum` lists of types, the tool descriptions and `MCP_INSTRUCTIONS` | What agents can publish |
| `cli.js` | The type read from a file name |
| `public/index.html`, `public/dashboard/publish.js` | Upload, paste and drop |
| `public/dashboard/base.js`, `library.js`, `file.js`, `start.js` | Names, icons and the file page |
| `lib/artifact-title.js` | A title taken from the content |
| `scripts/warm-compile-cache.mjs` | A faster first start of the image |

## Tests

- `test/<type>.test.js` for the check, with fixtures in `test/fixtures/<type>/`. See
  [test/bpmn.test.js](../test/bpmn.test.js).
- A block in `.github/workflows/smoke.sh`: publish, read the source, open the page, and one refusal.
  Search for `# --- bpmn`. Use a slug of your own and delete it at the end.
- Add the type to `TYPES` in [test/artifact-files.test.js](../test/artifact-files.test.js).
- Add a small file of the type to `TEXTS` in `test/offline.test.js`. That test fails until you do.

Then run `npm run check`, and look at the page in a browser. No test sees a blank viewer.

## Documentation

- [docs/formats.md](formats.md): what the format is, what is refused and what the viewer does.
- [docs/api.md](api.md), [docs/cli.md](cli.md) and [docs/mcp.md](mcp.md), where they list types.
- `README.md` under Features, and `CHANGELOG.md` under Unreleased.
