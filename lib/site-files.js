// The files a website (a ZIP upload) may hold. The server and the local bridge read the same list, so
// that the bridge does not send a file the server would refuse.
import path from 'node:path';

const EXTENSIONS = new Set([
  'html', 'htm', 'css', 'js', 'mjs', 'json', 'txt', 'md', 'xml', 'csv',
  'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'avif',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'mp3', 'wav', 'ogg', 'mp4', 'webm', 'pdf', 'wasm', 'map', 'webmanifest',
  // Flutter web build outputs: binary asset manifest, compiled shaders, CanvasKit symbol maps.
  'bin', 'frag', 'symbols',
]);

// Files permitted by exact name: extensionless and dot files of build outputs (Flutter's `NOTICES`
// license bundle and `.last_build_id` marker).
export const SITE_NAMES = new Set(['NOTICES', '.last_build_id']);

export const isSiteFile = (name) => EXTENSIONS.has(path.posix.extname(name).slice(1).toLowerCase()) || SITE_NAMES.has(path.posix.basename(name));
