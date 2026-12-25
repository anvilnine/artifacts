// The page where a person lets an MCP client in, at /oauth/authorize. It looks like /connect and borrows
// its styles. Everything the client sent is checked before it gets here, and what the page shows of it
// is the client's name from our own list and the address on this computer it returns to.

import { notFoundBrandSlots } from './branding.js';
import { CONNECT_CSS, WARN_SVG } from './connect-page.js';
import { clientNames } from './oauth-clients.js';
import { fillShell } from './shells.js';
import { escapeHtml } from './social.js';

const DAY = 24 * 60 * 60 * 1000;

const SCRIPT = `
  (function () {
    var byId = function (id) { return document.getElementById(id); };
    var main = byId('main');
    var meta = function (name) { return (document.querySelector('meta[name="' + name + '"]') || {}).content || ''; };
    var busy = false;
    var timer = null;
    // A press that was meant for what was in front of this page must not answer it.
    var armed;
    function arm() { armed = performance.now() + 600; }
    arm();
    addEventListener('focus', arm);
    document.addEventListener('visibilitychange', arm);
    // Kept through the sign-in and the reload, which come from this address.
    var web = meta('oauth-from') === 'web';
    try {
      if (web) sessionStorage.setItem('oauthFromWeb', location.search);
      web = sessionStorage.getItem('oauthFromWeb') === location.search;
    } catch (e) {}

    function show(state) {
      clearInterval(timer);
      main.dataset.state = state;
      document.querySelectorAll('[data-show]').forEach(function (part) { part.hidden = part.dataset.show !== state; });
      scrollTo(0, 0);
      document.querySelector('[data-show="' + state + '"] h1').focus();
    }

    function decide(decision, pressed) {
      if (busy) return;
      if (performance.now() < armed) { byId('review-error').textContent = 'Read this first, then select your answer again.'; return; }
      busy = true;
      byId('review-error').textContent = '';
      var idle = pressed.textContent;
      pressed.textContent = pressed.dataset.busy;
      pressed.setAttribute('aria-busy', 'true');
      function fail(message) {
        busy = false;
        pressed.textContent = idle;
        pressed.removeAttribute('aria-busy');
        byId('review-error').textContent = message;
      }
      fetch('/api/auth/oauth/decide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Artifacts-Csrf': meta('artifacts-csrf') },
        body: JSON.stringify({ handle: meta('oauth-review'), decision: decision }),
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (answer) {
          if (res.ok) {
            show(decision === 'allow' ? 'allowed' : 'denied');
            return location.replace(answer.to);
          }
          if (res.status === 401) return show('session');
          if (res.status === 409) return show('expired');
          if (answer.code === 'unavailable') return show('paused');
          fail(answer.error || 'Something went wrong. Start the sign-in again in your app.');
        });
      }).catch(function () { fail('No answer came back. Check your network and try again.'); });
    }

    // Signed in in the other tab, or came here from another site, where the browser holds the session
    // back. Opening the same address once more from here brings the session along.
    function resume(first) {
      if (document.hidden || main.dataset.state !== 'signed-out') return;
      fetch('/api/auth/session').then(function (res) { return res.json(); }).then(function (answer) {
        if (!answer.authenticated) return;
        if (first === true) {
          if (sessionStorage.getItem('oauthResumed')) return;
          sessionStorage.setItem('oauthResumed', '1');
        }
        location.replace(location.href);
      }).catch(function () {});
    }
    addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    addEventListener('pageshow', function (event) { if (event.persisted) location.replace(location.href); });

    if (main.dataset.state !== 'review') return resume(true);
    try { sessionStorage.removeItem('oauthResumed'); } catch (e) {}
    byId('web').hidden = !web;
    byId('allow').addEventListener('click', function () { decide('allow', this); });
    byId('deny').addEventListener('click', function () { decide('deny', this); });
    // Never on the button that allows, so a second press of Enter cannot approve.
    byId('deny').focus({ preventScroll: true });
    var end = Date.now() + Number(meta('oauth-seconds')) * 1000;
    function step() {
      var left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      if (!left) return show('expired');
      byId('left').textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    }
    step();
    timer = setInterval(step, 500);
  })();`;

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex, nofollow">{{REVIEW}}
<title>Allow an app</title>{{FAVICON}}
<style nonce="{{NONCE}}">
{{PAGE_CSS}}
${CONNECT_CSS}
  .decide { margin-top: var(--s4); }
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
      <p class="lead">{{CLIENT}} wants to publish here. {{SIGN_IN_LEAD}}</p>{{SIGN_IN}}
    </section>
    <section data-show="session">
      <h1 tabindex="-1">Your sign-in ended</h1>
      <p class="lead">Sign in to this dashboard again, then start the sign-in again in {{CLIENT}}.</p>{{SIGN_IN}}
    </section>
    <section data-show="review">
      <h1 tabindex="-1" id="ask">Allow {{CLIENT}} to publish?</h1>
      <p class="can"><b>It can</b> read your private files and what reviewers wrote, publish and replace files, change who can open a file, end links and take files offline.</p>
      <p class="can"><b>It cannot</b> delete files, change settings or manage keys.</p>
      <p class="can"><b>It lasts</b> until you remove it, and {{LONGEST}} days at the most. It ends sooner if {{CLIENT}} does not use it for {{UNUSED}} days.</p>
      <p class="can"><b>To end it</b>, open Connect in the dashboard and select Remove. It stops at once. Links it already made keep working until you make them new.</p>
      <noscript><p class="error">Turn on JavaScript in your browser to use this page.</p></noscript>
      <div class="decide">
        <div class="match" id="match">
          <p>The answer goes to an app on the computer with this browser. Its name is not verified: any program there can use it.</p>
          <p class="pairing"><span><small>App</small> <strong>{{CLIENT}}</strong></span> <span><small>Goes back to</small> <strong>{{RETURN}}</strong></span></p>
        </div>
        <p class="warn" id="own">${WARN_SVG}<span>Only allow this if you started it yourself just now. Never send anybody the address your browser shows next.</span></p>
        <p class="warn" id="web" hidden>${WARN_SVG}<span>A web page or a link opened this, not an app on this computer. If you did not start it, select Deny.</span></p>
        <p class="error" id="review-error" role="alert"></p>
        <div class="pair">
          <button class="act quiet" id="deny" type="button" aria-describedby="ask own match" data-busy="Denying…">Deny</button>
          <button class="act" id="allow" type="button" aria-describedby="ask own match" data-busy="Allowing…">Allow publishing</button>
        </div>
        <p class="closes">This review closes in <span class="left" id="left"></span>.</p>
      </div>
    </section>
    <section data-show="allowed">
      <h1 tabindex="-1">Allowed</h1>
      <p class="lead">Go back to {{CLIENT}}.</p>
    </section>
    <section data-show="denied">
      <h1 tabindex="-1">Nothing was allowed</h1>
      <p class="lead">{{CLIENT}} got no access. Your files and links are as they were.</p>
    </section>
    <section data-show="expired">
      <h1 tabindex="-1">This review has ended</h1>
      <p class="lead">This page did not allow anything. Start the sign-in again in {{CLIENT}}.</p>
    </section>
    <section data-show="paused">
      <h1 tabindex="-1">You cannot connect now</h1>
      <p class="lead">Nothing new can be published here at the moment. <a href="/">Your dashboard</a> says why.</p>
    </section>
    <section data-show="unknown">
      <h1 tabindex="-1">This server does not know that app</h1>
      <p class="lead">You can sign in here from {{CLIENTS}}. For another app, make a key under <a href="/#connect">Connect in the dashboard</a>.</p>
      <p class="note">Did not start this? Close the page. Nothing was allowed.</p>
    </section>
    <section data-show="return">
      <h1 tabindex="-1">This request is not safe to answer</h1>
      <p class="lead">It says it comes from {{CLIENT}}, but its answer would go to a place that {{CLIENT}} does not use.</p>
      <p class="note">Close this page. If you started the sign-in yourself, update {{CLIENT}} and try again.</p>
    </section>
    <section data-show="address">
      <h1 tabindex="-1">Open this page at its own address</h1>
      <p class="lead">This server answers at {{ADDRESS}}. Use that address in your app.</p>
      <p class="note">If you did, the proxy in front of this server must pass on the Host header.</p>
    </section>
    <section data-show="browser">
      <h1 tabindex="-1">Update your browser</h1>
      <p class="lead">Open this page in an up to date browser to allow {{CLIENT}}.</p>
      <p class="note">This one does not say how the page was opened.</p>
    </section>{{FOOTER}}
  </main>
  </div>
  <script nonce="{{NONCE}}">${SCRIPT}
  </script>
</body>
</html>
`;

// Signing in happens in another tab, so this address and what the client sent stay here. Its own
// address is never handed to the sign-in as a way back.
function signIn(elsewhere) {
  const url = elsewhere ? elsewhere.url : '/';
  return {
    SIGN_IN_LEAD: url ? 'Sign in to this dashboard, then return here.' : 'Open this dashboard from your account page, then return here.',
    SIGN_IN: url ? `\n      <a class="act" href="${escapeHtml(url)}" target="_blank" rel="noopener">Sign in</a>` : '',
  };
}

// `client` is an entry of lib/oauth-clients.js. `handle`, `csrf`, `redirect` and `life` come with a review.
export function oauthPage({ state, nonce, address, branding, elsewhere, client, handle, csrf, redirect, life, fromWeb }) {
  // Hidden here and not by the script, so the right state shows before any script runs.
  const page = PAGE.replaceAll(/data-show="([a-z-]+)"/g, (part, name) => (name === state ? part : `${part} hidden`));
  const meta = (facts) => Object.entries(facts).map(([name, value]) => `\n<meta name="${name}" content="${escapeHtml(value)}">`).join('');
  const review = { 'artifacts-csrf': csrf, 'oauth-review': handle, 'oauth-seconds': String((life?.review ?? 0) / 1000) };
  return fillShell(page, {
    ...notFoundBrandSlots(branding),
    ...signIn(elsewhere),
    STATE: state,
    NONCE: nonce,
    REVIEW: meta({ ...(fromWeb && { 'oauth-from': 'web' }), ...(handle && review) }),
    CLIENT: escapeHtml(client?.name ?? 'your app'),
    CLIENTS: escapeHtml(new Intl.ListFormat('en-GB', { type: 'disjunction' }).format(clientNames)),
    RETURN: redirect ? escapeHtml(new URL(redirect).host) : '',
    ADDRESS: escapeHtml(address),
    LONGEST: String((life?.longest ?? 0) / DAY),
    UNUSED: String((life?.unused ?? 0) / DAY),
  });
}
