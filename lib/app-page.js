// The install page for an app build, as shell slot values.
//
// Pure: everything it needs arrives as arguments (the stored record, the URLs the server built,
// the QR code), so a unit test can render every state the page has with no server, and the
// serve path stays a lookup and a string fill.
//
// One page serves three readers. On an iPhone or iPad it is an Install button; on Android it is
// a download with the steps that follow; on a computer it is a QR code to move the reader to the
// phone. The server guesses which from the User-Agent so the first paint is right, and the shell
// script corrects the guess (an iPad asks for the desktop site and says "Macintosh"). All three
// sets of markup are in the page; the body class picks one.

import { appBuildId, appDownloadName, appInfo, ipaInstallBlocker } from './app-build.js';
import { timeLeft } from './expiry.js';
import { escapeHtml } from './social.js';

const DESKTOP_PACKAGES = {
  dmg: ['macOS', 'Open the disk image. Drag the app to Applications or run the installer inside.'],
  pkg: ['macOS', 'Open the package and follow the steps in Installer.'],
  msix: ['Windows', 'Open the package in App Installer and select Install.'],
  deb: ['Debian or Ubuntu', 'Open the package in your software manager and select Install.'],
};

const ANDROID_VERSIONS = {
  21: '5.0', 22: '5.1', 23: '6', 24: '7.0', 25: '7.1', 26: '8.0', 27: '8.1', 28: '9', 29: '10',
  30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16',
};

const PROFILE_LABEL = {
  adhoc: 'Ad Hoc',
  development: 'Development',
  enterprise: 'Enterprise',
  'app-store': 'App Store',
  unreadable: 'Damaged profile',
};

// Soon enough that a tester should hear about it before the app stops opening.
const EXPIRY_WARN_MS = 14 * 24 * 60 * 60 * 1000;

export function guessPlatform(userAgent = '') {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'ios';
  if (/Android/i.test(userAgent)) return 'android';
  return 'desktop';
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function androidRequirement(sdk) {
  if (!Number.isFinite(sdk)) return '';
  const v = ANDROID_VERSIONS[sdk];
  return v ? `Android ${v} (API ${sdk})` : `API ${sdk}`;
}

// The tile that stands in for an icon: the app's first letter on a colour taken from its id, so
// every build of one app gets the same tile and two apps on one server rarely share one.
function tileStyle(seed) {
  let h = 0;
  for (const ch of seed || 'app') h = (h * 31 + ch.codePointAt(0)) >>> 0;
  const hue = h % 360;
  return `--tile-a: hsl(${hue} 62% 52%); --tile-b: hsl(${(hue + 38) % 360} 70% 38%);`;
}

function tileLetter(name) {
  const ch = [...(name || '').trim()][0];
  return ch ? ch.toLocaleUpperCase() : '?';
}

function row(label, value, { mono = false, wrap = false } = {}) {
  if (!value) return '';
  const cls = ['v', mono ? 'mono' : '', wrap ? 'wrap' : ''].filter(Boolean).join(' ');
  return `<div class="row"><dt>${escapeHtml(label)}</dt><dd class="${cls}">${value}</dd></div>`;
}

function hashRow(label, hash) {
  if (!hash) return '';
  return row(label, `<span class="hash">${escapeHtml(hash)}</span><button class="copy" type="button" data-copy="${escapeHtml(hash)}" aria-label="Copy ${escapeHtml(label)}">Copy</button>`, { mono: true, wrap: true });
}

// The build details in a tester's report, one line each. A line break in a name becomes a space, so
// it cannot pass for another detail. The slug can be all it takes to open the page, so a title that
// only repeats it stays out, and so does a link or a word with =, which can hold a key. A phone runs the APK made from a bundle, never the bundle, so that APK
// is the file named, with the bundle's checksum for the developer who built it.
function reportText(meta, info, apkSha) {
  const sha = (hash) => hash?.slice(0, 12);
  return [
    ['App', info.name || (meta.title !== meta.slug && meta.title)],
    ['Version', info.version],
    ['Build', info.build],
    [meta.type === 'ipa' ? 'Bundle ID' : 'Package', info.id],
    ['File type', apkSha ? 'APK made from an AAB' : meta.type.toUpperCase()],
    [apkSha ? 'APK SHA-256 (first 12)' : 'SHA-256 (first 12)', sha(apkSha || info.sha256)],
    ['AAB SHA-256 (first 12)', apkSha && sha(info.sha256)],
  ].map(([label, value]) => [label, (value || '').replace(/\S*(?:\/\/|\/a\/|=)\S*/gi, '').replace(/[\s\p{Cc}]+/gu, ' ').trim()])
    .filter(([, value]) => value)
    .map((line) => line.join(': '))
    .join('\n');
}

function steps(items) {
  return `<ol class="steps">${items.map((s) => `<li>${s}</li>`).join('')}</ol>`;
}

function note(text, tone = 'info') {
  return `<p class="note note-${tone}">${text}</p>`;
}

// `urls` can include a universal APK for an AAB or an itms-services link for an IPA.
// `qrSvg`: the code as inline SVG. `https`: whether the artifact address is https, which iOS insists on.
export function appPageSlots(meta, { urls, shareUrl = '', qrSvg, https, platform, mark = '', now = Date.now() }) {
  const info = appInfo(meta);
  const type = meta.type;
  const title = meta.title || info.name || meta.slug;
  const name = info.name || title;
  const h = escapeHtml;
  const size = formatBytes(info.size);
  const ext = `.${type}`;
  const download = h(urls.download);
  const universalApk = h(urls.universalApk || '');

  const versionText = info.version
    ? `${info.version}${info.build && info.build !== info.version ? ` (${info.build})` : ''}`
    : info.build || '';

  // ---- the action panel for each reader ----
  let ios = '';
  let android = '';
  let desktop = '';
  function downloadButton(url, label, bytes, primary = false) {
    const attrs = primary ? 'class="btn btn-primary" id="install"' : 'class="btn btn-quiet"';
    const amount = formatBytes(bytes);
    return `<a ${attrs} href="${url}" download data-bytes="${Number.isFinite(bytes) ? bytes : 0}">Download ${h(label)}${amount ? ` <span class="dim">${h(amount)}</span>` : ''}</a>`;
  }
  const secondaryDownload = downloadButton(download, ext, info.size);
  let desktopDownload = secondaryDownload;

  const desktopPackage = DESKTOP_PACKAGES[type];
  if (desktopPackage) {
    const [os, instructions] = desktopPackage;
    desktop = downloadButton(download, type.toUpperCase(), info.size, true) + note(instructions);
    ios = android = note(`Open this link on ${os} to install the app.`) + secondaryDownload;
    desktopDownload = '';
  } else if (type === 'ipa') {
    const blocker = ipaInstallBlocker(info, { https, now });
    const p = info.profile || {};
    const expiringSoon = p.expiresAt && Date.parse(p.expiresAt) - now < EXPIRY_WARN_MS && Date.parse(p.expiresAt) > now;
    let deviceLine = '';
    if (p.kind === 'adhoc' || p.kind === 'development') {
      deviceLine = note(Number.isFinite(p.devices)
        ? `Only the ${p.devices} device${p.devices === 1 ? '' : 's'} registered in this build's profile can install it.`
        : "Only devices registered in this build's profile can install it.");
    }
    const afterSteps = [
      'Tap <strong>Install</strong>, then <strong>Install</strong> again in the prompt.',
      'Go to the Home Screen. The app icon fills in as it downloads.',
    ];
    if (p.kind === 'enterprise') {
      afterSteps.push(`Before the first launch, open <strong>Settings &rsaquo; General &rsaquo; VPN &amp; Device Management</strong> and trust the developer profile for this app.`);
    } else if (p.kind === 'adhoc' || p.kind === 'development') {
      afterSteps.push('On iOS 16 and later, turn on <strong>Settings &rsaquo; Privacy &amp; Security &rsaquo; Developer Mode</strong> and restart if iOS asks for it.');
    }
    // When only a missing HTTPS stands in the way, a tester cannot change that; the sender can.
    if (blocker && !https && !ipaInstallBlocker(info, { https: true, now })) {
      ios = note('Ask the sender for an HTTPS install link.', 'stop') + downloadButton(download, 'file only', info.size);
    } else if (blocker) {
      ios = `${note(h(blocker), 'stop')}${secondaryDownload}`;
    } else {
      ios = `<a class="btn btn-primary" id="install" href="${h(urls.install)}">Install</a>`
        + (expiringSoon ? note(`The profile expires in ${timeLeft(p.expiresAt, now)}, on ${h(formatDate(p.expiresAt))}. After that the app stops opening.`, 'warn') : '')
        + deviceLine
        + steps(afterSteps)
        + note('Nothing happening? Open this page in Safari. Links opened inside other apps often cannot start an install.', 'quiet');
    }
    android = `${note('This is an iPhone and iPad build. Open this page on an iOS device to install it.')}${secondaryDownload}`;
    desktop = blocker ? note(h(blocker), 'stop') : '';
  } else if (type === 'apk' || universalApk) {
    const apkBytes = universalApk ? meta.app?.universalApk?.size : info.size;
    android = downloadButton(universalApk || download, 'APK', apkBytes, true)
      + steps([
        'Open the file from the download notification, or from <strong>Files &rsaquo; Downloads</strong>.',
        'If Android asks, allow your browser to install unknown apps, then go back.',
        'Tap <strong>Install</strong>.',
      ])
      // Removing an app takes its data with it, so that comes before the advice to remove it.
      + note('Removing an app can delete what it saved on your phone. If Android refuses the update because of an older copy, ask the sender and back up anything you need before you uninstall it.', 'quiet');
    ios = `${note('This is an Android build. Open this page on an Android device to install it.')}${secondaryDownload}`;
    if (universalApk) {
      android += secondaryDownload;
      desktopDownload = downloadButton(universalApk, 'APK', apkBytes) + secondaryDownload;
    }
  } else {
    // aab
    const bundle = appDownloadName(meta);
    const archive = bundle.replace(/\.aab$/, '.apks');
    const cmd = `bundletool build-apks --bundle='${h(bundle)}' --output='${h(archive)}' --mode=universal\nbundletool install-apks --apks='${h(archive)}'`;
    const aabPanel = note('An Android App Bundle is the format Google Play takes. A phone cannot install it directly: upload it to Play Console, or turn it into an APK with bundletool.')
      + `<pre class="cmd"><code>${cmd}</code></pre>`
      + secondaryDownload;
    android = aabPanel;
    ios = aabPanel;
    desktop = aabPanel;
    desktopDownload = '';
  }

  const showQr = !desktopPackage && (type !== 'aab' || !!universalApk);

  // ---- details ----
  const rows = [];
  rows.push(row('Version', h(versionText)));
  rows.push(row(type === 'ipa' ? 'Bundle ID' : 'Package', h(info.id || ''), { mono: true, wrap: true }));
  if (type === 'ipa') {
    rows.push(row('Requires', info.minOs ? `iOS ${h(info.minOs)}` : ''));
    const dev = info.devices.map((d) => (d === 'iphone' ? 'iPhone' : 'iPad')).join(', ');
    rows.push(row('Runs on', h(dev)));
    const p = info.profile;
    if (p) {
      const bits = [PROFILE_LABEL[p.kind] || 'Unknown'];
      if (Number.isFinite(p.devices)) bits.push(`${p.devices} device${p.devices === 1 ? '' : 's'}`);
      if (p.expiresAt) bits.push(`${Date.parse(p.expiresAt) <= now ? 'expired' : 'expires'} ${formatDate(p.expiresAt)}`);
      rows.push(row('Signing', h(bits.join(' · '))));
      if (p.teamId) rows.push(row('Team ID', h(p.teamId), { mono: true }));
    } else {
      rows.push(row('Signing', 'No provisioning profile'));
    }
  } else if (!desktopPackage) {
    rows.push(row('Requires', h(androidRequirement(info.minSdk))));
    rows.push(row('Targets', h(androidRequirement(info.targetSdk))));
    if (info.debuggable) rows.push(row('Build', 'Debuggable'));
  }
  rows.push(row('Size', h(size)));
  rows.push(row('Uploaded', h(formatDate(meta.updatedAt || meta.createdAt))));
  if (meta.expiresAt) rows.push(row('Link expires', `in ${timeLeft(meta.expiresAt, now)} · ${h(formatDate(meta.expiresAt))}`));
  rows.push(hashRow(universalApk ? 'AAB SHA-256' : 'SHA-256', info.sha256));
  if (universalApk) rows.push(hashRow('APK SHA-256', meta.app.universalApk.sha256));

  const platformLabel = desktopPackage ? desktopPackage[0] : type === 'ipa' ? 'iOS' : type === 'apk' ? 'Android' : 'Android App Bundle';

  return {
    TITLE: h(versionText ? `${title} ${versionText}` : title),
    NAME: h(name),
    TILE_STYLE: tileStyle(info.id || name),
    TILE_LETTER: h(tileLetter(name)),
    SUBLINE: h([versionText, platformLabel].filter(Boolean).join(' · ')),
    SHARE_URL: h(shareUrl),
    BUILD_SHA: h(info.sha256 || ''),
    BUILD_VERSION: h(versionText),
    BUILD_FILES: h(appBuildId(meta)),
    BUILD_MARK: h(mark),
    REPORT: h(reportText(meta, info, universalApk && meta.app.universalApk.sha256)),
    NOTES: info.releaseNotes
      ? `<section class="notes" aria-labelledby="notes-title"><h2 id="notes-title">What’s new</h2><p id="notes-text">${h(info.releaseNotes)}</p></section>`
      : '',
    PLATFORM: platform,
    TYPE: type,
    PANEL_IOS: ios,
    PANEL_ANDROID: android,
    PANEL_DESKTOP: desktop,
    QR: showQr ? qrSvg : '',
    QR_CLASS: showQr ? '' : 'no-qr',
    QR_CAPTION: type === 'ipa' ? 'Scan with the iPhone or iPad camera' : 'Scan with the Android phone camera',
    DESKTOP_DOWNLOAD: desktopDownload,
    DETAILS: rows.join(''),
  };
}
