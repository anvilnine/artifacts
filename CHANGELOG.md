# Changelog

## Unreleased

### Added

- Nested projects. A project can be a path such as `Acme/Website/Q4` (up to 4 levels, 200
  chars), and a name with no `/` is a top-level project exactly as before, so nothing needs
  migrating. `GET /api/artifacts?project=<path>&descendants=1` returns a whole subtree, and new
  `/api/projects` routes list, create, rename (moving everything under it) and delete projects,
  so a folder can exist while it is still empty. See [docs/api.md](docs/api.md).
- Preview images: each artifact can carry a PNG, JPEG or WebP picture for its dashboard card.
  `PUT`, `GET` and `DELETE /api/artifacts/:slug/preview`, a `preview` object on list rows, and
  `artifacts preview <slug> <image>`, `--clear` and `publish --preview`. A rename keeps it, a
  duplicate copies it. See [preview images](docs/api.md#preview-images).
- Automatic previews: set `PREVIEW_CHROMIUM` to a Chromium binary (or `auto`) and the server
  screenshots html, jsx, tsx, md, bpmn and zip artifacts after each publish, private ones
  included, without minting a share link. `POST /api/artifacts/:slug/preview/refresh` takes one
  again, and `GET /api/config` reports `previews.auto`. The Docker `previews` target installs
  Chromium. See [deploying](docs/deploy.md#automatic-preview-images).

### Changed

- **The branding accent has to read 4.5:1 on the light paper `#FAF9FA`**, up from 3:1 on
  `#0b0d0f` and white, because the console is going light first and draws links and white-label
  buttons in it. Mid-tone accents that used to be accepted, oranges such as `#f0502a` among them,
  are now refused. A stored accent that no longer passes is logged once at boot and replaced by
  the built-in one rather than breaking anything. The dark-theme accent is now the accent
  lightened until it reads 4.5:1 on `#201F37`, written as a hex value instead of a `color-mix()`.

- `npm run check` runs the unit tests and the smoke suite against a throwaway server in one
  command, and `npm run clean` removes stray servers, temp data and merged worktrees.
- The test suites are about a third smaller, and a random smoke failure caused by
  `curl | grep -q` under `pipefail` is fixed.

## 1.5.0

### Added

- A server with [AAB conversion enabled](docs/deploy.md#universal-apk-conversion)
  adds a signed universal APK to bundle uploads. The original bundle stays available.
