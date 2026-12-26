// The look every page around a shared file has in common: the colors for light and dark, one
// spacing scale, the type, and the folded sheet the password and dead-end pages are printed on.
//
// lib/branding.js fills the accent in and hands the result to a shell as {{PAGE_CSS}}, so nothing
// here may hold a slot of its own: fillShell makes one pass.

// The fonts this server already serves, also on the address for shared files (lib/origins.js).
const FONTS = `  @font-face { font-family: 'Bricolage'; src: url('/fonts/bricolage.woff2?v=1') format('woff2'); font-weight: 200 800; font-stretch: 75% 100%; font-display: swap; }
  @font-face { font-family: 'Funnel Sans'; src: url('/fonts/funnel-sans-400.woff2?v=1') format('woff2'); font-weight: 400; font-display: swap; }
  @font-face { font-family: 'Funnel Sans'; src: url('/fonts/funnel-sans-600.woff2?v=1') format('woff2'); font-weight: 600; font-display: swap; }
  @font-face { font-family: 'JB Mono'; src: url('/fonts/jbmono-500.woff2?v=1') format('woff2'); font-weight: 500; font-display: swap; }`;

const LIGHT = `color-scheme: light;
    --wall: #E7E9F8; --paper: #FAF9FA; --raised: #FFFFFF; --hover: #EFEEF8; --fold: #D7D5E7;
    --hair: #C9C6DF; --edge: #847FA9; --ink: #0C0B15; --muted: #4B4766;
    --danger: #B42318; --danger-bg: #FDEBE8; --warn: #7A4B00; --warn-bg: #FFF3D6;`;

const DARK = `color-scheme: dark;
    --wall: #0C0B15; --paper: #201F37; --raised: #29284A; --hover: #2F2E54; --fold: #3F3B69;
    --hair: #3A3760; --edge: #908BBA; --ink: #F0EFF7; --muted: #B6B2D2;
    --danger: #FF8A7A; --danger-bg: #3A1C24; --warn: #FFC861; --warn-bg: #33280F;`;

const roles = (a) => `--acc-t: ${a.text}; --btn: ${a.fill}; --on-btn: ${a.label};`;

// The colors and nothing else, for a page that cannot load the fonts above (the library card an
// agent shows). `data-theme` on the root wins over the device.
export function tokenCss({ light, dark }) {
  return `  :root {
    ${LIGHT}
    ${roles(light)}
    color-scheme: light dark;
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
    ${DARK}
    ${roles(dark)}
    }
  }
  :root[data-theme="dark"] {
    ${DARK}
    ${roles(dark)}
  }
  :root[data-theme="light"] {
    ${LIGHT}
    ${roles(light)}
  }`;
}

// `accent`: { text, fill, label } for each theme. `text` draws links and focus rings; `fill` sits
// under `label` on the main button.
export function pageCss({ light, dark }) {
  return `${FONTS}
  :root {
    ${LIGHT}
    ${roles(light)}
    color-scheme: light dark;
    --disp: 'Bricolage', system-ui, sans-serif;
    --sans: 'Funnel Sans', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --mono: 'JB Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    --s1: 4px; --s2: 8px; --s3: 12px; --s4: 16px; --s5: 24px; --s6: 32px; --s7: 48px;
    --ease: cubic-bezier(.2, .85, .25, 1);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
    ${DARK}
    ${roles(dark)}
    }
  }
  :root[data-theme="dark"] {
    ${DARK}
    ${roles(dark)}
  }
  :root[data-theme="light"] {
    ${LIGHT}
    ${roles(light)}
  }
  *, *::before, *::after { box-sizing: border-box; }
  [hidden] { display: none !important; }
  :focus-visible { outline: 3px solid var(--acc-t); outline-offset: 2px; }
  .sender { display: flex; align-items: center; gap: var(--s3); margin: 0 0 var(--s6); padding-right: var(--s6); min-width: 0; }
  .sender img { flex: none; height: 36px; width: auto; max-width: 160px; object-fit: contain; border-radius: 8px; }
  .sender span { font: 700 1.0625rem/1.25 var(--disp); letter-spacing: -.01em; overflow-wrap: anywhere; }
  .sender.quiet img { height: 28px; border-radius: 7px; }
  .sender.quiet span { font-size: .9375rem; color: var(--muted); }
  @media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto; } }`;
}

// The folded sheet: the password and dead-end pages are printed on one, and so is the page a
// pinned copy leaves behind when its link ends.
export const PAPER_CSS = `  .lift { width: 100%; max-width: 408px; filter: drop-shadow(0 12px 28px rgb(20 14 70 / .14)); }
  .sheet {
    --ear: 32px; position: relative; padding: var(--s6) var(--s5) var(--s5);
    background: var(--paper); border-radius: 16px;
    clip-path: polygon(0 0, calc(100% - var(--ear)) 0, 100% var(--ear), 100% 100%, 0 100%);
    box-shadow: inset 0 0 0 1.5px var(--hair);
  }
  .sheet::after {
    content: ''; position: absolute; top: 0; right: 0; width: var(--ear); height: var(--ear);
    background: linear-gradient(225deg, transparent 50%, var(--fold) 50%); border-radius: 0 0 0 6px;
  }
  .sheet h1 { margin: 0 0 var(--s3); font: 800 1.75rem/1.15 var(--disp); letter-spacing: -.02em; text-wrap: balance; overflow-wrap: anywhere; }
  .sheet .lead { margin: 0; color: var(--muted); text-wrap: pretty; }
  .brandfooter { margin: var(--s5) 0 0; padding-top: var(--s4); border-top: 1px solid var(--hair); font-size: .8125rem; color: var(--muted); overflow-wrap: anywhere; }`;

// The password page and the dead-end pages: one sheet, the sender on top, one heading, one
// sentence, one action.
export const SHEET_CSS = `  html { background: var(--wall); }
  body {
    margin: 0; min-height: 100vh; min-height: 100dvh;
    display: flex; align-items: center; justify-content: center;
    padding: var(--s5) var(--s4) var(--s7);
    background: var(--wall); color: var(--ink);
    font: 400 1rem/1.5 var(--sans); -webkit-font-smoothing: antialiased;
  }
${PAPER_CSS}
  .act {
    display: flex; align-items: center; justify-content: center; gap: var(--s2);
    width: 100%; min-height: 48px; margin-top: var(--s5); padding: var(--s3) var(--s4);
    border: 0; border-radius: 10px; background: var(--btn); color: var(--on-btn);
    font: 600 1rem/1.2 var(--sans); cursor: pointer;
    transition: filter .15s, transform .15s var(--ease);
  }
  .act:hover { filter: brightness(1.12); }
  .act:active { transform: scale(.985); }
  .act.quiet { background: transparent; color: var(--ink); box-shadow: inset 0 0 0 1.5px var(--edge); }
  .act.quiet:hover { filter: none; background: var(--hover); }
  @media (prefers-reduced-motion: reduce) { .act { transition: none; } .act:active { transform: none; } }
  @media (forced-colors: active) { .act, .act.quiet { border: 1px solid ButtonText; } }`;

// The controls of the page around a shared file: the quiet toolbar button, the one filled button,
// and the outlined one beside it. Text is sized in rem, so it follows the reader's text size.
export const CONTROLS_CSS = `  .act, .main-btn, .line-btn {
    flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; gap: var(--s2);
    min-width: 44px; min-height: 44px; margin: 0; padding: 0 var(--s3);
    border: 0; border-radius: 10px; background: transparent; color: var(--ink);
    font: 600 .875rem/1.2 var(--sans); text-align: center; text-decoration: none; cursor: pointer;
    transition: background-color .12s, filter .12s;
  }
  .act:hover { background: var(--hover); }
  .main-btn { padding: 0 var(--s4); background: var(--btn); color: var(--on-btn); }
  .main-btn:hover { filter: brightness(1.12); }
  .main-btn[aria-disabled="true"] { cursor: progress; filter: saturate(.6); }
  .line-btn { box-shadow: inset 0 0 0 1.5px var(--edge); }
  .line-btn:hover { background: var(--hover); }
  .act svg, .main-btn svg, .line-btn svg { flex: none; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  @media (prefers-reduced-motion: reduce) { .act, .main-btn, .line-btn { transition: none; } }
  /* The forced colours of Windows take the fills away, and with them what makes a button a button. */
  @media (forced-colors: active) { .act, .main-btn, .line-btn { border: 1px solid ButtonText; } }
  /* Said to a screen reader, where the eye already has it on a button. */
  .dk-said { position: absolute; width: 1px; height: 1px; margin: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }`;

// The kiln, drawn small, for the moment an answer is sent: the sheet goes in, the fire takes it.
// Under a second, and a still picture for a reader who asked for less motion.
export const KILN_SVG = `<svg class="dk-kiln" viewBox="0 0 120 112" width="120" height="112" aria-hidden="true">
  <defs><clipPath id="dkMouth"><path d="M0 0H120V104H0Z"/></clipPath></defs>
  <path class="dk-arch" d="M14 108V66a46 46 0 0 1 92 0v42Z"/>
  <path class="dk-glow" d="M34 108V74a26 26 0 0 1 52 0v34Z"/>
  <g class="dk-fire">
    <path fill="#FF6A1A" d="M47 106c-9-6-11-16-7-24 3-7 10-10 13-16 2-4 3-8 0-12 10 3 19 13 17 24 4-2 5-5 5-8 7 7 10 17 7 25-2 5-5 9-9 11Z"/>
    <path fill="#FFD447" d="M55 106c-5-4-6-11-3-16 3-6 9-9 11-13 0 6 4 8 7 13 3 5 2 12-3 16Z"/>
  </g>
  <g clip-path="url(#dkMouth)"><g class="dk-leaf">
    <path fill="#FAF9FA" stroke="#847FA9" stroke-width="2" stroke-linejoin="round" d="M47 14h18l9 9v27H47Z"/>
    <path fill="#D7D5E7" stroke="#847FA9" stroke-width="2" stroke-linejoin="round" d="M65 14l9 9h-9Z"/>
    <path class="dk-tick" fill="none" stroke="#2E16DF" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" d="M53 33l5 6 10-12"/>
  </g></g>
  <path class="dk-base" d="M6 108h108" />
</svg>`;

export const KILN_CSS = `  .dk-kiln { display: block; margin: 0 auto; overflow: visible; }
  .dk-arch { fill: #0C0B15; }
  .dk-glow { fill: #3A1C10; }
  .dk-base { stroke: var(--edge); stroke-width: 3; stroke-linecap: round; fill: none; }
  :root[data-theme="dark"] .dk-arch { fill: #3F3B69; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .dk-arch { fill: #3F3B69; } }
  .dk-fire { transform-box: fill-box; transform-origin: 50% 100%; }
  .dk-leaf { opacity: 0; }
  .dk-tick { display: none; }
  .yes .dk-tick { display: inline; }
  @media (prefers-reduced-motion: no-preference) {
    .dk-leaf { animation: dk-in .5s cubic-bezier(.5, 0, .8, .4) both; }
    .dk-fire { animation: dk-flare .45s .4s var(--ease) both; }
  }
  @keyframes dk-in { 0% { opacity: 1; transform: translateY(-14px); } 80% { opacity: 1; } 100% { opacity: 0; transform: translateY(58px) scale(.55); transform-origin: 60px 40px; } }
  @keyframes dk-flare { 0% { transform: scale(.8); } 45% { transform: scale(1.22); } 100% { transform: scale(1); } }`;

// The small line about a newer version. It also sits on a Markdown page, which has colors of its
// own, so it carries the few it needs on itself.
export function noticeCss({ light, dark }) {
  const night = `--n-paper: #29284A; --n-ink: #F0EFF7; --n-muted: #B6B2D2; --n-edge: #908BBA; --n-hair: #3A3760; --n-hover: #2F2E54; --n-btn: ${dark.fill}; --n-on: ${dark.label}; --n-ring: ${dark.text};`;
  return `  #draftNotice {
    --n-paper: #FFFFFF; --n-ink: #0C0B15; --n-muted: #4B4766; --n-edge: #847FA9; --n-hair: #C9C6DF; --n-hover: #EFEEF8; --n-btn: ${light.fill}; --n-on: ${light.label}; --n-ring: ${light.text};
  }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) #draftNotice { ${night} } }
  :root[data-theme="dark"] #draftNotice { ${night} }`;
}

// "Something is happening": a small folded sheet and a moving line. It fades in late, so a file
// that opens at once shows only its own background.
export const LOADING_CSS = `  .dk-loading {
    position: absolute; inset: 0; z-index: 1;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--s3);
    padding: var(--s5); text-align: center; background: var(--wall); color: var(--muted);
    font: 400 .875rem/1.45 var(--sans);
  }
  .dk-loading > * { margin: 0; animation: dk-appear .3s .25s both; }
  .dk-loading .leaf {
    width: 32px; height: 40px; background: var(--paper); border-radius: 4px;
    box-shadow: inset 0 0 0 1.5px var(--edge);
    clip-path: polygon(0 0, calc(100% - 11px) 0, 100% 11px, 100% 100%, 0 100%);
  }
  .dk-loading .track { width: 120px; height: 3px; border-radius: 3px; overflow: hidden; background: var(--fold); }
  .dk-loading .track::after {
    content: ''; display: block; width: 40%; height: 100%; border-radius: 3px; background: var(--acc-t);
    animation: dk-run 1.1s ease-in-out infinite alternate;
  }
  @keyframes dk-appear { from { opacity: 0; } }
  @keyframes dk-run { to { transform: translateX(150%); } }
  @media (prefers-reduced-motion: reduce) {
    .dk-loading > * { animation-duration: 1ms; }
    .dk-loading .track::after { animation: none; width: 100%; }
  }`;
