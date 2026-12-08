# Changelog

## Unreleased

### Changed

- `npm run check` runs the unit tests and the smoke suite against a throwaway server in one
  command, and `npm run clean` removes stray servers, temp data and merged worktrees.
- The test suites are about a third smaller, and a random smoke failure caused by
  `curl | grep -q` under `pipefail` is fixed.

## 1.5.0

### Added

- A server with [AAB conversion enabled](docs/deploy.md#universal-apk-conversion)
  adds a signed universal APK to bundle uploads. The original bundle stays available.
