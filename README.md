# fornborg

vardeFM in the browser. Two stations, A and B, run over vardeFM's simulated FM channel in a Web
Worker and play a scenario: A calls B, sends a text and disconnects, over a clean channel, a
marginal one or a fading one at walking, town and highway speed, with 10 KiB instead of a short
text, or to a B that does not answer. The page draws each burst on a timeline, with a strip above
each station's lane where its busy detector hears the channel busy (left out under its own bursts,
when its receiver does not run), and prints the log. A second view lays one burst open: which
subcarriers of which OFDM symbols carry what, how strong each measures in the transmitted audio,
which cells carry a given byte of the text, and where the payload's points land.

<!-- prettier-ignore -->
| Path | What |
|---|---|
| `crates/fornborg-core` | The station pair, a session that takes host input, the scenarios that drive it, and one burst built and measured on its own. No I/O. |
| `crates/fornborg-wasm` | wasm-bindgen wrapper. |
| `web/` | Preact page and worker, built with Vite. |

vardeFM is a git dependency pinned in `Cargo.toml`.

## Run

Needs the `wasm32-unknown-unknown` Rust target, `wasm-pack` and Node.

```sh
cd web
npm install
npm run wasm
npm run dev
```

Open the address Vite prints. The page opens on `#/netsim`. Pick a scenario: its description shows
next to the picker, and its defaults load into the mode, CNR and burst detector controls, which can
then be changed. The scenario's fading and seed have no control and always apply. Press Run. The
speed, from real time to as fast as possible, can also change while the session runs. With Sound set
to mono or stereo, the page plays what a receiver on the channel hears, at 1x and 2x only, and the
timeline and the log follow the sound. 2x plays at twice the pitch. Stereo puts A's transmissions on
the left and B's on the right, with 20 % of each also on the other side. When a run ends, the log
sums up its goodput: the payload bytes that reached each host, and the rate in bits per second over
the data phase (from the sender's first burst with codewords to the last byte delivered) and over
the whole run. While a run goes, the Run button reads Stop; it ends the run early and sums up its
goodput up to the simulated time the worker had reached.

The OFDM burst view, `#/ofdm`, builds one burst of fixed English text for a mode, speed level and
codeword count, and draws it as a waterfall: subcarriers across, OFDM symbols down, so the grid
grows downwards with the burst. Each cell shows its role (leader, preambles, pilots, header,
payload), its magnitude as measured by an FFT of its symbol in the transmitted audio, or, as a third
layer, a spectrogram of that audio. Pointing at a cell shows its measured values; in the
spectrogram, also the level that the frame under the pointer reads at the carrier's centre. The
first burst of a mode builds that mode's modem; the view reports how long that took. The leader is
drawn collapsed unless "to scale" is ticked. A header or payload cell also shows the point it sends,
the point read back from the clean audio, and for each of its bits which codeword it belongs to and,
for an information bit, the bit before scrambling and the scramble bit. Below the grid, picking a
byte of the text (or a CRC byte), a whole codeword or the header lights up the cells that send its
bits; a byte also gets a table of its 8 bits' scramble step and cells. A constellation shows every
payload cell's point as read back from the clean burst, over the points the level sends, with the
traced and the hovered cells marked.

`cargo test` runs the scenarios natively and checks that each reaches the outcome it is meant to
show. It also checks one burst's cell roles against vardeFM's layout, and its measured levels in the
grid and the spectrogram. fornborg copies vardeFM's private burst bit layout (seeds, scrambling,
coding, interleaving, slot order; `crates/fornborg-core/src/bits.rs`) until vardeFM exposes it, and
a test requires the copy's carrier values to modulate to vardeFM's own audio sample for sample, in
both modes, at every level. `npm test` in `web/` tests the worker protocol in Node, sessions and
burst requests, with the wasm replaced by a fake, the audio player's ring buffer, the queue that
holds events until their sound has played, how a picked scenario's defaults load into the controls,
the goodput summary, how the burst view maps a point on its drawing to a cell and a spectrogram
frame, how it averages spectrogram frames down to the rows it has pixels for, how it traces bits to
cells, the constellation's grid and scale, and its refusal of a canvas palette with a missing
colour.

With [just](https://github.com/casey/just) 1.42 or later and [uv](https://github.com/astral-sh/uv)
installed, `just ci` runs the checks that CI runs (zizmor's online audits only when `GH_TOKEN` is
set), `just fmt` formats the Rust, the web code and the Markdown, and `just dev` builds the wasm and
starts the dev server. `just --list` shows the other recipes.

## Deploy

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
`no-referrer` and a Permissions Policy that denies devices. The preview server sends all of these
except HSTS; the dev server sends only the isolation headers, because it injects CSS inline. Check a
change that loads something new with `npm run build` and `npm run preview`. Cloudflare features that
inject scripts into the page (for example Bot Fight Mode, JavaScript detections, Rocket Loader,
Email Address Obfuscation and Web Analytics auto-injection) are blocked by this policy, so they stay
off for the `sa6tig.com` zone.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT)
at your option.
