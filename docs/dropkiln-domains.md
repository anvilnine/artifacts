# Dropkiln domains

This product is being renamed to **Dropkiln** (`docs/superpowers/plans/backlogs/backlog-6-rebrand.md`,
a local planning doc that is not committed). Both domains are bought and both resolve through
Cloudflare nameservers on the Anvil Nine Cloudflare account, as of 2026-08-06:

- `dropkiln.com` = company and product: marketing, docs, blog, dashboard at `app.dropkiln.com`,
  email. Cookies live here.
- `dropkiln.app` = user content only: tenant sites and artifacts at `<name>.dropkiln.app`. Wildcard,
  Cloudflare for SaaS custom hostnames, and the routing Worker all attach to this zone. Never set a
  dashboard cookie here.

Backlog 6 T6.1.1 said `anvilnine.com` would stay off Cloudflare. That is no longer true; all five
Anvil Nine zones are on the one account now. Nothing about the `.com` / `.app` split changes.

Current state worth knowing before you plan anything DNS-shaped: both apexes have proxied A records
pointing at an origin that is down, so `https://dropkiln.com` returns **522**. Neither zone has a
DMARC record, so the T6.1.2 parking task (null MX + SPF + DMARC on both) is still open. Org-level
table: `../docs/domains.md` (in the parent anvilnine checkout).
