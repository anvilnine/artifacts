# Changelog

## Unreleased

### Added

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

- `npm run check` runs the unit tests and the smoke suite against a throwaway server in one
  command, and `npm run clean` removes stray servers, temp data and merged worktrees.
- The test suites are about a third smaller, and a random smoke failure caused by
  `curl | grep -q` under `pipefail` is fixed.

## 1.5.0

### Added

- A server with [AAB conversion enabled](docs/deploy.md#universal-apk-conversion)
  adds a signed universal APK to bundle uploads. The original bundle stays available.
