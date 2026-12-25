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

// `accent`: { text, fill, label } for each theme. `text` draws links and focus rings; `fill` sits
// under `label` on the main button.
export function pageCss({ light, dark }) {
  const roles = (a) => `--acc-t: ${a.text}; --btn: ${a.fill}; --on-btn: ${a.label};`;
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
  .sender span { font: 700 17px/1.25 var(--disp); letter-spacing: -.01em; overflow-wrap: anywhere; }
  .sender.quiet img { height: 28px; border-radius: 7px; }
  .sender.quiet span { font-size: 15px; color: var(--muted); }
  @media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto; } }`;
}

// The password page and the dead-end pages: one sheet, the sender on top, one heading, one
// sentence, one action.
export const SHEET_CSS = `  html { background: var(--wall); }
  body {
    margin: 0; min-height: 100vh; min-height: 100dvh;
    display: flex; align-items: center; justify-content: center;
    padding: var(--s5) var(--s4) var(--s7);
    background: var(--wall); color: var(--ink);
    font: 400 16px/1.5 var(--sans); -webkit-font-smoothing: antialiased;
  }
  .lift { width: 100%; max-width: 408px; filter: drop-shadow(0 12px 28px rgb(20 14 70 / .14)); }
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
  h1 { margin: 0 0 var(--s3); font: 800 28px/1.15 var(--disp); letter-spacing: -.02em; text-wrap: balance; }
  .lead { margin: 0; color: var(--muted); text-wrap: pretty; }
  .act {
    display: flex; align-items: center; justify-content: center; gap: var(--s2);
    width: 100%; min-height: 48px; margin-top: var(--s5); padding: var(--s3) var(--s4);
    border: 0; border-radius: 10px; background: var(--btn); color: var(--on-btn);
    font: 600 16px/1.2 var(--sans); cursor: pointer;
    transition: filter .15s, transform .15s var(--ease);
  }
  .act:hover { filter: brightness(1.12); }
  .act:active { transform: scale(.985); }
  .act.quiet { background: transparent; color: var(--ink); box-shadow: inset 0 0 0 1.5px var(--edge); }
  .act.quiet:hover { filter: none; background: var(--hover); }
  .brandfooter { margin: var(--s5) 0 0; padding-top: var(--s4); border-top: 1px solid var(--hair); font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
  @media (prefers-reduced-motion: reduce) { .act { transition: none; } .act:active { transform: none; } }`;

// "Something is happening": a small folded sheet and a moving line. It fades in late, so a file
// that opens at once shows only its own background.
export const LOADING_CSS = `  .dk-loading {
    position: absolute; inset: 0; z-index: 1;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--s3);
    padding: var(--s5); text-align: center; background: var(--wall); color: var(--muted);
    font: 400 14px/1.45 var(--sans);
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
