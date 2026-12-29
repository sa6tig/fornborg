# fornborg

[vardeFM](https://github.com/notepid/vardeFM) in the browser. Try it live at
<https://fornborg.sa6tig.com>!

Features:

- Net simulator: vardeFM stations play out scenarios over a simulated FM channel, directly or
  through a digipeater, or overheard by a silent third station. The timeline marks a burst lost when
  the station it is for did not decode it, whoever else did. It also shows each detection that did
  not become a burst, and each wait a station's link plans before its next burst.
- OFDM explorer: interactive demo of how vardeFM constructs its bursts
- Monitor: decodes vardeFM bursts from a sound card input, such as a radio's audio, or from a WAV
  file, and logs each burst with its session, level, SNR, call signs and the start of its payload.
  Receive only: it never transmits.

<!-- prettier-ignore -->
| Path | What |
|---|---|
| `crates/fornborg-core` | Stations joined by a simulated channel (the pair, or another topology), a session that takes host input, the scenarios that drive it, one burst built and measured on its own, and a receive-only monitor (`RxMon` in `rxmon.rs`) that decodes received audio. No I/O. |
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

Open the address Vite prints. The net simulator is at `#/netsim`, the OFDM explorer at `#/ofdm`, the
monitor at `#/monitor`, and the sensitivity view, which finds the CNR at which the whole receiver
loses 10 % of bursts at a chosen level and burst detector, at `#/sensitivity`. Its advanced controls
count frame errors at one CNR by hand. The monitor's sound card input needs the page served from
`localhost` or HTTPS, as browsers offer the microphone nowhere else.

`cargo test` runs the scenarios natively and checks that each reaches its intended outcome.
`npm test` in `web/` tests the page and worker logic in Node, with the wasm replaced by a fake.

The sensitivity view draws vardeFM's recorded level curves from `web/src/baseline.json`, which
`just baseline` converts from vardeFM's `crates/vardefm-modem/perf/levels.toml` at the pinned rev
(Python 3.11 or later, run through uv). CI fails when the committed file no longer matches the
pinned rev. The ignored test `knee_per_level` in `crates/fornborg-core/src/sensitivity.rs` runs the
view's knee search natively for every level of both modes, with both detectors, and prints each knee
beside its recorded point.

`crates/fornborg-core/src/bits.rs` copies vardeFM's private burst bit layout until vardeFM exposes
it; a test requires the copy to modulate to vardeFM's own audio sample for sample. Two more copies
serve the monitor until vardeFM exposes their originals: `resample.rs` copies the cubic `Resampler`
from `vardefm-audio`, and `calls.rs` copies `parse_calls_payload` and `norm_call` from
`vardefm-link`. `tests/rxmon.rs` checks that the monitor reads the call signs of a session's connect
request.

With [just](https://github.com/casey/just) 1.42 or later, [uv](https://github.com/astral-sh/uv) and
[cargo-deny](https://github.com/EmbarkStudios/cargo-deny) installed, `just ci` runs the checks that
CI runs (zizmor's online audits only when `GH_TOKEN` is set), `just fmt` formats the Rust, the web
code and the Markdown, and `just dev` builds the wasm and starts the dev server. `just --list` shows
the other recipes.

## Deploy

Automatically deploys to <https://fornborg.sa6tig.com> after push to main. How it is deployed and
served is in [deploy/README.md](deploy/README.md).

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT)
at your option.
