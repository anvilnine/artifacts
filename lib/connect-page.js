// The page where a person approves a terminal, at /connect. One sheet in the shared page style, with
// every state in it and one of them shown. The server picks the first state. After that the script
// moves between them, and it writes everything it got from the server as text, never as HTML.
//
// Nothing here reads the address: no code, no choice and no way back can come in through a link.

import { notFoundBrandSlots } from './branding.js';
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

const CSS = `
  h1:focus { outline: none; }
  .sheet a { color: var(--acc-t); }
  .sheet a.act { color: var(--on-btn); text-decoration: none; }
  .sheet a.act.quiet { color: var(--ink); }
  .act + .act { margin-top: var(--s2); }
  .act[aria-busy="true"] { cursor: progress; opacity: .6; }
  .note { margin: var(--s4) 0 0; font-size: 14px; color: var(--muted); overflow-wrap: anywhere; }
  form { margin-top: var(--s5); }
  label { display: block; margin-bottom: var(--s2); font-size: 14px; font-weight: 600; }
  #code {
    width: 100%; min-height: 56px; padding: var(--s3); text-align: center; text-transform: uppercase; letter-spacing: .12em;
    border: 1.5px solid var(--edge); border-radius: 10px; background: var(--raised); color: var(--ink);
    font: 500 22px/1.2 var(--mono);
  }
  #code:focus-visible { outline-offset: 0; border-color: var(--acc-t); }
  #code[aria-invalid="true"] { border-color: var(--danger); }
  .error { margin: var(--s2) 0 0; padding: var(--s2) var(--s3); border-radius: 8px; background: var(--danger-bg); color: var(--danger); font-size: 14px; font-weight: 600; line-height: 1.4; }
  .error:empty { display: none; }
  form .act { margin-top: var(--s4); }
  dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--s2) var(--s4); margin: var(--s4) 0 0; padding: var(--s4); border-radius: 10px; background: var(--raised); box-shadow: inset 0 0 0 1px var(--hair); font-size: 14px; }
  dt { color: var(--muted); }
  dd { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
  dd small { display: block; font-size: 13px; font-weight: 400; color: var(--muted); }
  .match { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--s1) var(--s4); margin: var(--s2) 0 0; padding: var(--s3) var(--s4); border-radius: 10px; box-shadow: inset 0 0 0 1.5px var(--edge); font-size: 18px; }
  .match span { font: 500 18px/1.5 var(--mono); }
  .left { font-variant-numeric: tabular-nums; }`;

const SCRIPT = `
  (function () {
    var byId = function (id) { return document.getElementById(id); };
    var main = byId('main');
    var csrf = (document.querySelector('meta[name="artifacts-csrf"]') || {}).content || '';
    var code = byId('code');
    var codeError = byId('code-error');
    var reviewError = byId('review-error');
    var SYSTEMS = { macos: 'macOS', linux: 'Linux', windows: 'Windows' };
    var handle = null;
    var busy = false;
    var timer = null;

    function text(id, value) { byId(id).textContent = value; }

    function show(state) {
      clearInterval(timer);
      if (state !== 'review') handle = null;
      if (state === 'enter') code.value = '';
      codeError.textContent = '';
      reviewError.textContent = '';
      code.removeAttribute('aria-invalid');
      main.dataset.state = state;
      document.querySelectorAll('[data-show]').forEach(function (part) { part.hidden = part.dataset.show !== state; });
      if (state === 'enter') code.focus();
      // Never on the button that allows, so a second press of Enter cannot approve.
      else if (state === 'review') byId('deny').focus({ preventScroll: true });
      else document.querySelector('[data-show="' + state + '"] h1').focus();
    }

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

    function working(on) {
      busy = on;
      document.querySelectorAll('button').forEach(function (button) { button.setAttribute('aria-busy', String(on)); });
      code.readOnly = on;
    }

    function send(path, body) {
      working(true);
      return fetch('/api/auth/connect/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Artifacts-Csrf': csrf },
        body: JSON.stringify(body),
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (answer) {
          return { ok: res.ok, status: res.status, wait: Number(res.headers.get('Retry-After')) || 60, answer: answer };
        });
      }).finally(function () { working(false); });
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
      show('review');
      handle = found.handle;
      var until = found.expiresAt ? when(found.expiresAt) : null;
      text('ask', until ? 'Allow publishing until ' + until + '?' : 'Allow publishing until you remove it?');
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
      text('r-end', until || 'When you remove it');
      countdown(found.expires_in, function (left) {
        text('left', Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'));
      }, function () { show('expired'); });
    }

    byId('form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (busy) return;
      function fail(message) {
        codeError.textContent = message;
        code.setAttribute('aria-invalid', 'true');
        code.focus();
      }
      if (code.value.replace(/[\\s-]/g, '').length !== 8) return fail('Enter all 8 letters of the code.');
      send('lookup', { user_code: code.value }).then(function (result) {
        if (result.ok) return review(result.answer);
        if (ended(result)) return;
        fail(result.answer.error || 'Something went wrong. Try again in a moment.');
      }, function () { fail('No connection. Check your network and try again.'); });
    });
    code.addEventListener('input', function () {
      codeError.textContent = '';
      code.removeAttribute('aria-invalid');
    });

    function decide(decision) {
      if (busy || !handle) return;
      send('decide', { handle: handle, decision: decision }).then(function (result) {
        if (result.ok) {
          text('a-name', result.answer.name);
          return show(result.answer.status);
        }
        if (ended(result)) return;
        if (result.status === 409) return show('expired');
        reviewError.textContent = result.answer.error || 'Something went wrong. Run connect again.';
      }, function () { reviewError.textContent = 'No answer came back. Your terminal shows if it worked.'; });
    }
    byId('allow').addEventListener('click', function () { decide('allow'); });
    byId('deny').addEventListener('click', function () { decide('deny'); });
    document.querySelectorAll('[data-again]').forEach(function (button) {
      button.addEventListener('click', function () { show('enter'); });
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
<title>Connect a terminal</title>{{FAVICON}}
<style nonce="{{NONCE}}">
{{PAGE_CSS}}
${CSS}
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
    </section>
    <section data-show="session">
      <h1 tabindex="-1">Your sign-in ended</h1>
      <p class="lead">Sign in again and restart connect.</p>{{SIGN_IN}}
    </section>
    <section data-show="enter">
      <h1 tabindex="-1">Connect a terminal</h1>
      <p class="lead">Enter the code from your terminal. Stop if someone sent you a code or link.</p>
      <noscript><p class="error">Turn on JavaScript in your browser to use this page.</p></noscript>
      <form id="form" autocomplete="off" novalidate>
        <label for="code">Code</label>
        <input id="code" type="text" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="24" aria-describedby="code-error">
        <p class="error" id="code-error" role="alert"></p>
        <button class="act" type="submit">Continue</button>
      </form>
    </section>
    <section data-show="review">
      <h1 tabindex="-1" id="ask"></h1>
      <p class="lead" id="own">Only allow this if you ran the command yourself just now.</p>
      <p class="note">This computer can read your private files and what reviewers wrote. It can publish and replace files, change who can open a file, end links and take files offline. It cannot delete files, change settings or manage keys.</p>
      <dl>
        <dt>Dashboard</dt><dd id="r-origin"></dd>
        <dt>Signed in as</dt><dd id="r-account"></dd>
        <dt>Key name</dt><dd id="r-name"></dd>
        <dt>Scope</dt><dd id="r-scope"></dd>
        <dt>Ends</dt><dd><span id="r-end"></span><small>Remove it any time under Connect in the dashboard.</small></dd>
        <dt>Asked by</dt><dd>Artifacts CLI on <span id="r-os"></span><small>Not verified</small></dd>
        <dt>Asked at</dt><dd id="r-time"></dd>
        <dt>Network</dt><dd id="r-network"></dd>
      </dl>
      <p class="note">Check the computer name and code in your terminal. The name is not verified.</p>
      <p class="match" id="match"><strong id="r-label"></strong><span id="r-code"></span></p>
      <p class="error" id="review-error" role="alert"></p>
      <button class="act" id="allow" type="button">Allow publishing</button>
      <button class="act quiet" id="deny" type="button" aria-describedby="ask own match">Deny</button>
      <p class="note">This review closes in <span class="left" id="left"></span>.</p>
    </section>
    <section data-show="approved">
      <h1 tabindex="-1">Approved</h1>
      <p class="lead">Return to your terminal.</p>
      <p class="note">The key is named <strong id="a-name"></strong>. To remove it, open <a href="/#connect">Connect in the dashboard</a>.</p>
    </section>
    <section data-show="denied">
      <h1 tabindex="-1">Request denied</h1>
      <p class="lead">No key issued.</p>
    </section>
    <section data-show="expired">
      <h1 tabindex="-1">This review has ended</h1>
      <p class="lead">Check the code or run connect again.</p>
      <button class="act quiet" type="button" data-again>Enter a code</button>
    </section>
    <section data-show="throttled">
      <h1 tabindex="-1">Too many tries</h1>
      <p class="lead" id="wait"></p>
      <button class="act quiet" id="retry" type="button" data-again>Enter a code</button>
    </section>
    <section data-show="paused">
      <h1 tabindex="-1">You cannot connect now</h1>
      <p class="lead">Publishing is unavailable on this server.</p>
    </section>
    <section data-show="address">
      <h1 tabindex="-1">Open this page at its own address</h1>
      <p class="lead">This server answers at {{ADDRESS}}. Add /connect to that address and open it.</p>
      <p class="note">If you did, the proxy in front of this server must pass on the Host header.</p>
    </section>
    <section data-show="insecure">
      <h1 tabindex="-1">This needs an https address</h1>
      <p class="lead">This server is open over a connection that others on the network could read.</p>
      <p class="note">Whoever runs it can set BASE_URL to an https address. Plain http works only when BASE_URL is localhost. You can still make a key under <a href="/#connect">Connect in the dashboard</a>.</p>
    </section>
    <section data-show="browser">
      <h1 tabindex="-1">Update your browser</h1>
      <p class="lead">This browser does not say how the page was opened, so it cannot approve a terminal. Open the page in a current browser.</p>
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
  if (!elsewhere.url) return { SIGN_IN_LEAD: 'Open this dashboard from your account page, then return here.', SIGN_IN: '' };
  const url = new URL(elsewhere.url);
  url.searchParams.set('to', 'code');
  return {
    SIGN_IN_LEAD: 'You come back here after you sign in.',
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
