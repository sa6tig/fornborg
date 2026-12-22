# Deploy

The page is live at <https://fornborg.sa6tig.com>. Every push to `main` that passes CI deploys it to
Cloudflare Workers: the `deploy` job in `.github/workflows/ci.yml` builds `web/dist` and runs
`wrangler deploy` in `deploy/`, which serves it as static assets as `deploy/wrangler.toml` sets out.
`deploy/` is its own npm package, so the page's install and CI checks never pull in wrangler.

One-time setup, before the first deploy:

<!-- prettier-ignore -->
| Where | What |
|---|---|
| Cloudflare | An API token from the "Edit Cloudflare Workers" template, for the account and the `sa6tig.com` zone. The zone part lets the deploy create the custom domain. |
| Cloudflare | No DNS record named `fornborg.sa6tig.com`. The first deploy creates it and its certificate, and fails if one already exists. |
| GitHub | A `production` environment whose deployment branches are limited to `main`, holding the secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. |

The page is served cross-origin isolated: `web/public/_headers` sets
`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, and the
Vite dev and preview servers read the same file (`web/vite.config.ts`). Under these headers the page
can load nothing from another origin unless that origin allows it, and it can use
`SharedArrayBuffer`.

`_headers` also sets a Content Security Policy (same-origin resources only, plus WebAssembly
compilation; no inline scripts or styles, no `data:` URLs, no framing), HSTS, `nosniff`,
`no-referrer` and a Permissions Policy that denies devices, except the microphone to the page's own
origin: the monitor (`#/monitor`) reads a radio's audio through it. The browser still asks the user
before any capture starts. The preview server sends all of these except HSTS; the dev server sends
only the isolation headers, because it injects CSS inline. Check a change that loads something new
with `npm run build` and `npm run preview`. Cloudflare features that inject scripts into the page
(for example Bot Fight Mode, JavaScript detections, Rocket Loader, Email Address Obfuscation and Web
Analytics auto-injection) are blocked by this policy, so they stay off for the `sa6tig.com` zone.
