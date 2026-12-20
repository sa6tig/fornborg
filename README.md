# fornborg

vardeFM in the browser. Two stations run over vardeFM's simulated FM channel in a Web Worker and
play a scenario; the page draws each burst on a timeline and prints the log. A second view lays one
OFDM burst open, cell by cell.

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

Open the address Vite prints. The simulator is at `#/netsim`, the burst view at `#/ofdm`.

`cargo test` runs the scenarios natively and checks that each reaches its intended outcome.
`npm test` in `web/` tests the page and worker logic in Node, with the wasm replaced by a fake.

`crates/fornborg-core/src/bits.rs` copies vardeFM's private burst bit layout until vardeFM exposes
it; a test requires the copy to modulate to vardeFM's own audio sample for sample.

With [just](https://github.com/casey/just) 1.42 or later and [uv](https://github.com/astral-sh/uv)
installed, `just ci` runs the checks that CI runs (zizmor's online audits only when `GH_TOKEN` is
set), `just fmt` formats the Rust, the web code and the Markdown, and `just dev` builds the wasm and
starts the dev server. `just --list` shows the other recipes.

## Deploy

The page is live at <https://fornborg.sa6tig.com>. How it is deployed and served is in
[deploy/README.md](deploy/README.md).

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT)
at your option.
