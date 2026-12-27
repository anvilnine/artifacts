// The page where a person approves a terminal, at /connect. One sheet in the shared page style, with
// every state in it and one of them shown. The server picks the first state. After that the script
// moves between them, and it writes everything it got from the server as text, never as HTML.
//
// Nothing here reads the address: no code, no choice and no way back can come in through a link.

import { notFoundBrandSlots } from './branding.js';
import { KILN_CSS, KILN_SVG } from './page-style.js';
import { fillShell } from './shells.js';
import { escapeHtml } from './social.js';

export const connectPageCsp = (nonce) => [
  "default-src 'none'",
  `script-src 'nonce-${nonce}'`,
  `style-src 'nonce-${nonce}'`,
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

export const CONNECT_CSS = `
  body { padding-top: var(--s4); padding-bottom: var(--s5); }
  .lift { max-width: 440px; }
  .sender { margin-bottom: var(--s5); }
  .sender span { min-width: 0; }
  h1:focus { outline: none; }
  .sheet a { color: var(--acc-t); overflow-wrap: anywhere; }
  .sheet a.act { color: var(--on-btn); text-decoration: none; }
  .sheet a.act.quiet { color: var(--ink); }
  .act[aria-busy="true"] { cursor: progress; opacity: .6; }
  .note { margin: var(--s3) 0 0; font-size: .875rem; color: var(--muted); overflow-wrap: anywhere; text-wrap: pretty; }
  .warn { display: flex; gap: var(--s2); margin: var(--s3) 0 0; padding: var(--s2) var(--s3); border-radius: 10px; background: var(--warn-bg); color: var(--ink); font-size: .875rem; font-weight: 600; line-height: 1.45; text-wrap: pretty; }
  .warn svg { flex: none; width: 1.25em; height: 1.45em; fill: none; stroke: var(--warn); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }

  form { margin-top: var(--s5); }
  label { display: block; margin-bottom: var(--s2); font-size: .875rem; font-weight: 600; }
  .codebox { display: flex; justify-content: center; overflow: hidden; padding: var(--s3) var(--s1); border: 1.5px solid var(--edge); border-radius: 12px; background: var(--raised); cursor: text; }
  .codebox:focus-within { border-color: var(--acc-t); box-shadow: 0 0 0 2px var(--acc-t); }
  .codebox.bad, .codebox.bad:focus-within { border-color: var(--danger); }
  .codebox.bad:focus-within { box-shadow: 0 0 0 2px var(--danger); }
  /* Nine places of one width, four and four with the dash between, each with a line under it. */
  #code {
    --step: calc(1ch + .14em); flex: none; box-sizing: content-box; width: calc(9 * var(--step)); max-width: none; padding: 0 0 var(--s1); border: 0; outline: 0;
    color: var(--ink); font: 500 clamp(1.25rem, 8.4vw, 2rem)/1.3 var(--mono); letter-spacing: .14em; text-transform: uppercase;
    --lines: repeating-linear-gradient(90deg, var(--edge) 0 1ch, transparent 1ch var(--step));
    /* A little short of four places, so no sliver of a fifth line shows where the sizes are rounded. */
    --four: calc(4 * var(--step) - .1em);
    background: var(--lines) left bottom / var(--four) 2px no-repeat content-box, var(--lines) calc(5 * var(--step)) bottom / var(--four) 2px no-repeat content-box;
  }
  #code.long { width: auto; max-width: 100%; background: none; }
  .hint { margin: var(--s2) 0 0; font-size: .8125rem; color: var(--muted); }
  .error { margin: var(--s2) 0 0; padding: var(--s2) var(--s3); border-radius: 8px; background: var(--danger-bg); color: var(--danger); font-size: .875rem; font-weight: 600; line-height: 1.4; }
  .error:empty { display: none; }
  form .act { margin-top: var(--s4); }

  [data-show="review"] h1 { font-size: 1.5rem; }
  .can { margin: var(--s2) 0 0; font-size: .875rem; line-height: 1.45; color: var(--muted); text-wrap: pretty; overflow-wrap: anywhere; }
  .can b, .can span { color: var(--ink); font-weight: 600; }
  .more { margin-top: var(--s2); }
  .more summary { display: flex; align-items: center; gap: var(--s2); min-height: 44px; font-size: .875rem; font-weight: 600; cursor: pointer; list-style: none; border-radius: 8px; }
  .more summary::-webkit-details-marker { display: none; }
  .more summary::before { content: ''; width: .4em; height: .4em; margin: 0 .15em; border: solid var(--muted); border-width: 2px 2px 0 0; transform: rotate(45deg); }
  .more[open] summary::before { transform: rotate(135deg); }
  dl { display: grid; grid-template-columns: fit-content(40%) minmax(0, 1fr); gap: var(--s2) var(--s4); margin: 0 0 var(--s3); padding: var(--s4); border-radius: 10px; background: var(--raised); box-shadow: inset 0 0 0 1px var(--hair); font-size: .875rem; }
  dt { color: var(--muted); overflow-wrap: anywhere; }
  dd { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
  dd small { display: block; font-size: .8125rem; font-weight: 400; color: var(--muted); }

  /* The name, the code, the warning and the two answers stay together, and in view where they fit. */
  /* One height pinned or not, or a window right at the limit would flicker between the two. */
  .decide { padding: var(--s3) 0 var(--s2); border-top: 1px solid var(--hair); background: var(--paper); }
  .decide.stuck { position: sticky; bottom: 0; z-index: 1; margin: 0 calc(2px - var(--s5)); padding-inline: calc(var(--s5) - 2px); }
  .match p { margin: 0; font-size: .8125rem; color: var(--muted); text-wrap: pretty; }
  .match .pairing { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--s2) var(--s4); margin-top: var(--s2); padding: var(--s2) var(--s4) var(--s3); border-radius: 12px; box-shadow: inset 0 0 0 1.5px var(--edge); background: var(--raised); color: var(--ink); }
  .pairing > span { display: flex; flex-direction: column; min-width: 0; }
  .pairing small { font-size: .75rem; color: var(--muted); }
  .pairing strong { font: 700 1.25rem/1.4 var(--disp); overflow-wrap: anywhere; }
  .pairing #r-code { font: 500 1.375rem/1.27 var(--mono); letter-spacing: .06em; white-space: nowrap; }
  .pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 7.25em), 1fr)); gap: var(--s3); margin-top: var(--s3); }
  .pair .act { margin: 0; padding-inline: var(--s2); }
  .closes { margin: var(--s2) 0 0; text-align: center; font-size: .8125rem; color: var(--muted); }
  .left { font-variant-numeric: tabular-nums; }

  .done { text-align: center; }
  .done .dk-kiln { margin-bottom: var(--s4); }
  .done .next { margin-top: var(--s3); color: var(--ink); font-size: 1.0625rem; font-weight: 600; text-wrap: balance; }
  .later { margin-top: var(--s5); padding-top: var(--s4); border-top: 1px solid var(--hair); text-align: left; }
  .later p:first-child { margin-top: 0; }
  .later code { display: block; margin-top: var(--s2); padding: var(--s2) var(--s3); border-radius: 8px; background: var(--raised); box-shadow: inset 0 0 0 1px var(--hair); color: var(--ink); font: 500 .8125rem/1.5 var(--mono); overflow-wrap: anywhere; user-select: all; }
  @media (prefers-reduced-motion: no-preference) {
    [data-show="approved"] > :not(svg) { animation: rise .32s var(--ease) both; animation-delay: .45s; }
    [data-show="review"], [data-show="denied"] { animation: rise .2s var(--ease) both; }
  }
  @keyframes rise { from { opacity: 0; transform: translateY(8px); } }

  @media (max-width: 22em) {
    dl { grid-template-columns: minmax(0, 1fr); gap: 0; }
    dd { margin-bottom: var(--s3); }
  }
  /* Very large text, or a phone on its side: the whole block cannot stay in view, so the two
     answers do. These are ems of the reader's own text size. */
  @media (max-height: 30em) {
    .decide { display: contents; }
    .match { margin-top: var(--s3); }
    .pair { position: sticky; bottom: 0; z-index: 1; padding-block: var(--s2); background: var(--paper); }
  }

  /* A short phone: the same things, closer together. */
  @media (max-height: 700px) and (max-width: 500px) {
    body { padding: var(--s2) var(--s2) var(--s3); }
    .sheet { --ear: 24px; padding: var(--s4) var(--s4) var(--s3); }
    .sender { margin-bottom: var(--s3); }
    .sender img { height: 28px; }
    .decide { padding-block: var(--s2) var(--s1); }
    .decide.stuck { margin-inline: calc(2px - var(--s4)); padding-inline: calc(var(--s4) - 2px); }
    [data-show="review"] h1 { font-size: 1.25rem; margin-bottom: var(--s2); }
    .can { font-size: .8125rem; line-height: 1.4; margin-top: var(--s1); }
    .more { margin-top: 0; }
    .warn { margin-top: var(--s2); }
    .pair { margin-top: var(--s2); }
    .closes { margin-top: var(--s1); }
  }`;

export const WARN_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 2.8 20h18.4ZM12 10v4M12 17.2v.1"/></svg>';

const SCRIPT = `
  (function () {
    var byId = function (id) { return document.getElementById(id); };
    var main = byId('main');
    var csrf = (document.querySelector('meta[name="artifacts-csrf"]') || {}).content || '';
    var code = byId('code');
    var box = byId('codebox');
    var codeError = byId('code-error');
    var reviewError = byId('review-error');
    var decideBox = byId('decide');
    var SYSTEMS = { macos: 'macOS', linux: 'Linux', windows: 'Windows' };
    // What a code from this server looks like. Only such a one goes on by itself.
    var CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;
    var handle = null;
    var origin = '';
    var busy = false;
    var timer = null;
    var sent = '';
    var armed = 0;

    function text(id, value) { byId(id).textContent = value; }
    function letters(value) { return value.toUpperCase().replace(/[\\s\\u2010-\\u2015-]/g, ''); }

    function mistake(message) {
      codeError.textContent = message;
      box.classList.toggle('bad', !!message);
      if (message) code.setAttribute('aria-invalid', 'true'); else code.removeAttribute('aria-invalid');
    }

    function show(state, keep) {
      clearInterval(timer);
      if (state !== 'review') handle = null;
      if (state === 'enter' && !keep) { code.value = sent = ''; code.classList.remove('long'); }
      mistake('');
      reviewError.textContent = '';
      main.dataset.state = state;
      document.querySelectorAll('[data-show]').forEach(function (part) { part.hidden = part.dataset.show !== state; });
      scrollTo(0, 0);
      if (state === 'enter') code.focus();
      // Never on the button that allows, so a second press of Enter cannot approve.
      else if (state === 'review') { byId('details').open = false; byId('deny').focus({ preventScroll: true }); stick(); }
      else document.querySelector('[data-show="' + state + '"] h1').focus();
    }

    // Kept at the bottom of the window only where it leaves room to read what is above it.
    function stick() {
      decideBox.classList.toggle('stuck', decideBox.offsetHeight > 0 && decideBox.offsetHeight < innerHeight * .8);
    }
    addEventListener('resize', stick);
    if (window.ResizeObserver) new ResizeObserver(stick).observe(decideBox);

    function countdown(seconds, tick, done) {
      var end = Date.now() + seconds * 1000;
      clearInterval(timer);
      function step() {
        var left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
        if (left) return tick(left);
        clearInterval(timer);
        done();
      }
      step();
      timer = setInterval(step, 500);
    }

    function working(on, pressed) {
      busy = on;
      document.querySelectorAll('button').forEach(function (button) { button.setAttribute('aria-busy', String(on)); });
      if (pressed && pressed.dataset.busy) {
        if (on) { pressed.dataset.idle = pressed.textContent; pressed.textContent = pressed.dataset.busy; }
        else pressed.textContent = pressed.dataset.idle;
      }
      code.readOnly = on;
    }

    function send(path, body, pressed) {
      working(true, pressed);
      return fetch('/api/auth/connect/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Artifacts-Csrf': csrf },
        body: JSON.stringify(body),
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (answer) {
          return { ok: res.ok, status: res.status, wait: Number(res.headers.get('Retry-After')) || 60, answer: answer };
        });
      }).finally(function () { working(false, pressed); });
    }

    // The refusals that end what the person was doing. True when one of them was shown.
    function ended(result) {
      if (result.status === 401) return show('session'), true;
      if (result.answer.code === 'unavailable') return show('paused'), true;
      if (result.status === 429) {
        show('throttled');
        byId('retry').hidden = true;
        countdown(result.wait, function (left) {
          text('wait', 'Try again in ' + left + (left === 1 ? ' second.' : ' seconds.'));
        }, function () {
          text('wait', 'You can try again now.');
          byId('retry').hidden = false;
        });
        return true;
      }
      return false;
    }

    function when(iso) {
      return new Intl.DateTimeFormat(undefined, {
        day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
      }).format(new Date(iso));
    }

    function review(found) {
      handle = found.handle;
      origin = found.origin;
      var until = found.expiresAt ? when(found.expiresAt) : null;
      // The first two words of a date are the day and the month, and stay on one line.
      text('ask', until ? 'Allow publishing until ' + until.replace(' ', '\\u00a0') + '?' : 'Allow publishing until you remove it?');
      text('r-label', found.label);
      text('r-code', found.user_code);
      text('r-os', SYSTEMS[found.os] || found.os);
      text('r-network', found.network);
      text('r-time', when(found.requestedAt));
      text('r-origin', found.origin);
      byId('r-account').parentNode.hidden = !found.account;
      byId('r-account').previousElementSibling.hidden = !found.account;
      text('r-account', found.account || '');
      text('r-name', found.name);
      text('r-scope', found.scope);
      text('r-end', until || 'you remove it');
      // A press that was meant for the page before this one must not answer it.
      armed = performance.now() + 600;
      show('review');
      countdown(found.expires_in, function (left) {
        text('left', Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'));
      }, function () { show('expired'); });
    }

    function look() {
      if (busy) return;
      function fail(message) {
        mistake(message);
        code.focus();
      }
      var typed = letters(code.value);
      if (typed.length !== 8) return fail(typed.length > 8 ? 'A code has 8 letters. Take out the extra ones.' : 'Enter all 8 letters of the code.');
      sent = typed;
      mistake('');
      send('lookup', { user_code: code.value }, byId('go')).then(function (result) {
        if (result.ok) return review(result.answer);
        if (ended(result)) return;
        if (result.answer.code === 'code_not_found') return fail('That code did not match. Check it in your terminal, or run the command again.');
        fail(result.answer.error || 'Something went wrong. Try again in a moment.');
      }, function () { sent = ''; fail('No connection. Check your network and try again.'); });
    }

    // Capitals, four and four. The cursor stays after the letter it was after.
    function tidy() {
      var raw = code.value;
      var cursor = code.selectionStart;
      var at = letters(raw.slice(0, cursor)).length;
      var all = letters(raw);
      var dash = all.length > 4 || (all.length === 4 && /[\\s-]$/.test(raw));
      var next = dash ? all.slice(0, 4) + '-' + all.slice(4) : all;
      if (next !== raw) {
        code.value = next;
        var to = at > 4 || (at === 4 && cursor === raw.length && dash) ? at + 1 : at;
        code.setSelectionRange(to, to);
      }
      code.classList.toggle('long', all.length > 8);
    }

    function typed(event) {
      if (!event.isComposing) tidy();
      var all = letters(code.value);
      mistake(all.length > 8 ? 'A code has 8 letters. Take out the extra ones.'
        : all.length === 8 && !CODE.test(all) ? 'A code has no vowels and no numbers. Check it in your terminal.' : '');
      if (CODE.test(all) && all !== sent) look();
    }
    code.addEventListener('input', typed);
    code.addEventListener('compositionend', typed);
    // A whole line copied from the terminal: take the code out of it.
    code.addEventListener('paste', function (event) {
      var pasted = (event.clipboardData && event.clipboardData.getData('text')) || '';
      var found = /(?:^|[^A-Za-z0-9])([BCDFGHJKLMNPQRSTVWXZ]{4})[\\s\\u2010-\\u2015-]*([BCDFGHJKLMNPQRSTVWXZ]{4})(?![A-Za-z0-9])/i.exec(pasted);
      if (!found || code.readOnly) return;
      event.preventDefault();
      code.value = found[1] + found[2];
      typed({});
    });
    box.addEventListener('click', function (event) { if (event.target === box) code.focus(); });

    byId('form').addEventListener('submit', function (event) {
      event.preventDefault();
      look();
    });

    function decide(decision, pressed) {
      if (busy || !handle || performance.now() < armed) return;
      reviewError.textContent = '';
      send('decide', { handle: handle, decision: decision }, pressed).then(function (result) {
        if (result.ok) {
          text('a-name', result.answer.name);
          text('a-command', 'artifacts disconnect ' + origin);
          return show(result.answer.status);
        }
        if (ended(result)) return;
        if (result.status === 409) return show('expired');
        reviewError.textContent = result.answer.error || 'Something went wrong. Run the command again.';
      }, function () { reviewError.textContent = 'No answer came back. Your terminal shows if it worked.'; });
    }
    byId('allow').addEventListener('click', function () { decide('allow', this); });
    byId('deny').addEventListener('click', function () { decide('deny', this); });
    document.querySelectorAll('[data-again]').forEach(function (button) {
      button.addEventListener('click', function () { show('enter', button.id === 'retry'); });
    });

    // Signed in in the other tab, or came here from a link on another site, where the browser holds
    // the session back. Opening the page once more from here brings the session along.
    function resume(first) {
      var state = main.dataset.state;
      if (document.hidden || (state !== 'signed-out' && state !== 'session')) return;
      fetch('/api/auth/session').then(function (res) { return res.json(); }).then(function (answer) {
        if (!answer.authenticated) return;
        if (first === true) {
          if (sessionStorage.getItem('connectResumed')) return;
          sessionStorage.setItem('connectResumed', '1');
        }
        location.replace('/connect');
      }).catch(function () {});
    }
    addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    addEventListener('pageshow', function (event) { if (event.persisted) location.replace('/connect'); });

    if (main.dataset.state === 'enter') {
      try { sessionStorage.removeItem('connectResumed'); } catch (e) {}
      code.focus();
    } else resume(true);
  })();`;

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex, nofollow">{{CSRF}}
<title>Connect your terminal</title>{{FAVICON}}
<style nonce="{{NONCE}}">
{{PAGE_CSS}}
${KILN_CSS}
${CONNECT_CSS}
</style>
<script nonce="{{NONCE}}">
  try {
    var theme = localStorage.getItem('artifactTheme');
    if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);
  } catch (e) {}
</script>
</head>
<body>
  <div class="lift">
  <main class="sheet" id="main" data-state="{{STATE}}">
    {{SENDER}}
    <section data-show="signed-out">
      <h1 tabindex="-1">Sign in first</h1>
      <p class="lead">{{SIGN_IN_LEAD}}</p>{{SIGN_IN}}
      <p class="note">A code from your terminal works for five minutes.</p>
    </section>
    <section data-show="session">
      <h1 tabindex="-1">Your sign-in ended</h1>
      <p class="lead">Sign in again, then run the command again in your terminal.</p>{{SIGN_IN}}
    </section>
    <section data-show="enter">
      <h1 tabindex="-1">Connect your terminal</h1>
      <p class="lead">Type the code your terminal shows.</p>
      <p class="warn">${WARN_SVG}<span>Stop if someone sent you a code or a link.</span></p>
      <noscript><p class="error">Turn on JavaScript in your browser to use this page.</p></noscript>
      <form id="form" autocomplete="off" novalidate>
        <label for="code">Code</label>
        <div class="codebox" id="codebox"><input id="code" type="text" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="24" aria-describedby="code-error code-hint"></div>
        <p class="error" id="code-error" role="alert"></p>
        <p class="hint" id="code-hint">8 letters. Paste works. It goes on by itself.</p>
        <button class="act" id="go" type="submit" data-busy="Checking…">Continue</button>
      </form>
      <p class="note">No code yet? <a href="/#connect">Get the command under Connect</a>.</p>
    </section>
    <section data-show="review">
      <h1 tabindex="-1" id="ask"></h1>
      <p class="can"><b>This computer can</b> read your private files and what reviewers wrote, publish and replace files, change who can open a file, end links and take files offline.</p>
      <p class="can"><b>It cannot</b> delete files, change settings or manage keys.</p>
      <p class="can"><b>It lasts</b> until <span id="r-end"></span>. You can remove it any time under Connect in the dashboard.</p>
      <details class="more" id="details">
        <summary>Details</summary>
        <dl>
          <dt>Dashboard</dt><dd id="r-origin"></dd>
          <dt>Signed in as</dt><dd id="r-account"></dd>
          <dt>Key name</dt><dd id="r-name"></dd>
          <dt>Scope</dt><dd id="r-scope"></dd>
          <dt>Asked by</dt><dd>Artifacts CLI on <span id="r-os"></span><small>Not verified</small></dd>
          <dt>Asked at</dt><dd id="r-time"></dd>
          <dt>Network</dt><dd id="r-network"></dd>
        </dl>
      </details>
      <div class="decide" id="decide">
        <div class="match" id="match">
          <p>Check the computer name and code in your terminal. The name is not verified.</p>
          <p class="pairing"><span><small>Computer</small> <strong id="r-label"></strong></span> <span><small>Code</small> <span id="r-code"></span></span></p>
        </div>
        <p class="warn" id="own">${WARN_SVG}<span>Only allow this if you ran the command yourself just now.</span></p>
        <p class="error" id="review-error" role="alert"></p>
        <div class="pair">
          <button class="act quiet" id="deny" type="button" aria-describedby="ask own match" data-busy="Denying…">Deny</button>
          <button class="act" id="allow" type="button" aria-describedby="ask own match" data-busy="Allowing…">Allow publishing</button>
        </div>
        <p class="closes">This review closes in <span class="left" id="left"></span>.</p>
      </div>
    </section>
    <section class="done" data-show="approved">
      ${KILN_SVG}
      <h1 tabindex="-1" aria-describedby="a-next">Allowed</h1>
      <p class="next" id="a-next">Go back to your terminal. It finishes by itself.</p>
      <p class="note">It then shows what to ask your agent.</p>
      <div class="later">
        <p class="note">To end this access later, remove <strong id="a-name"></strong> under <a href="/#connect">Connect in the dashboard</a>.</p>
        <p class="note">Or run this on that computer:<code id="a-command"></code></p>
      </div>
    </section>
    <section data-show="denied">
      <h1 tabindex="-1" aria-describedby="d-next">Nothing was connected</h1>
      <p class="lead" id="d-next">You denied it, so no key was made. Your files and links are as they were.</p>
      <p class="note">Did not start this? You are done. Never type a code that somebody sends you.</p>
      <p class="note">If it was you, run the command again.</p>
    </section>
    <section data-show="expired">
      <h1 tabindex="-1" aria-describedby="x-next">This review has ended</h1>
      <p class="lead" id="x-next">This page did not allow anything.</p>
      <p class="note">Type the code again, or run the command again in your terminal.</p>
      <button class="act quiet" type="button" data-again>Enter a code</button>
    </section>
    <section data-show="throttled">
      <h1 tabindex="-1">Too many tries</h1>
      <p class="lead" id="wait"></p>
      <p class="note">Meanwhile, check the code in your terminal.</p>
      <button class="act quiet" id="retry" type="button" data-again>Enter a code</button>
    </section>
    <section data-show="paused">
      <h1 tabindex="-1">You cannot connect now</h1>
      <p class="lead">Nothing new can be published here at the moment. <a href="/">Your dashboard</a> says why.</p>
    </section>
    <section data-show="address">
      <h1 tabindex="-1">Open this page at its own address</h1>
      <p class="lead">This server answers at {{ADDRESS}}. Add /connect to that address and open it.</p>
      <p class="note">If you did, the proxy in front of this server must pass on the Host header.</p>
    </section>
    <section data-show="insecure">
      <h1 tabindex="-1">This needs an https address</h1>
      <p class="lead">Others on the network could read this connection. You can still make a key under <a href="/#connect">Connect in the dashboard</a>.</p>
      <p class="note">Whoever runs the server can set BASE_URL to an https address. Plain http works only when BASE_URL is localhost.</p>
    </section>
    <section data-show="browser">
      <h1 tabindex="-1">Update your browser</h1>
      <p class="lead">Open this page in an up to date browser to connect your terminal.</p>
      <p class="note">This one does not say how the page was opened.</p>
    </section>{{FOOTER}}
  </main>
  </div>
  <script nonce="{{NONCE}}">${SCRIPT}
  </script>
</body>
</html>
`;

// Where signing in happens. With one-time sign-in from another service that service sends the person
// back here, and `to=code` tells it to. Its address can be missing, and then there is no button.
function signIn(elsewhere) {
  if (!elsewhere) {
    return {
      SIGN_IN_LEAD: 'Sign in to this dashboard, then return here.',
      SIGN_IN: '\n      <a class="act" href="/" target="_blank" rel="noopener">Sign in</a>',
    };
  }
  if (!elsewhere.url) return { SIGN_IN_LEAD: 'Open this dashboard from your account, then return here.', SIGN_IN: '' };
  const url = new URL(elsewhere.url);
  url.searchParams.set('to', 'code');
  return {
    SIGN_IN_LEAD: 'Sign in to connect your terminal. You come back here afterwards.',
    SIGN_IN: `\n      <a class="act" href="${escapeHtml(url.href)}">Sign in</a>`,
  };
}

// `elsewhere` is null when people sign in here, or { url } of the service that signs them in.
export function connectPage({ state, csrf, nonce, address, branding, elsewhere }) {
  // Hidden here and not by the script, so the right state shows before any script runs.
  const page = PAGE.replaceAll(/data-show="([a-z-]+)"/g, (part, name) => (name === state ? part : `${part} hidden`));
  return fillShell(page, {
    ...notFoundBrandSlots(branding),
    ...signIn(elsewhere),
    STATE: state,
    NONCE: nonce,
    CSRF: csrf ? `\n<meta name="artifacts-csrf" content="${escapeHtml(csrf)}">` : '',
    ADDRESS: escapeHtml(address),
  });
}
