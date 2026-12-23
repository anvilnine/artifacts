// The dashboard smoke check reads these types outside the container, without node_modules.
export const DESKTOP_PLATFORMS = { dmg: 'macos', pkg: 'macos', msix: 'windows', deb: 'linux' };
export const APP_TYPES = ['apk', 'aab', 'ipa', ...Object.keys(DESKTOP_PLATFORMS)];
const APP_TYPE_SET = new Set(APP_TYPES);
export const isAppType = (type) => APP_TYPE_SET.has(type);

export const APP_MIME = {
  apk: 'application/vnd.android.package-archive',
  aab: 'application/octet-stream',
  ipa: 'application/octet-stream',
  dmg: 'application/x-apple-diskimage',
  pkg: 'application/octet-stream',
  msix: 'application/msix',
  deb: 'application/vnd.debian.binary-package',
};
