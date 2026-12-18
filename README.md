# fornborg

vardeFM in the browser. Two stations, A and B, run over vardeFM's simulated FM channel in a Web Worker and play a fixed script: A calls B, sends a text and disconnects. The page draws each burst on a timeline and prints the log.

| Path | What |
|---|---|
| `crates/fornborg-core` | The station pair and the script. No I/O. |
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

Open the address Vite prints. The page opens on `#/demo`. Set the CNR and the burst detector, and press Run. The session plays in real time. Add `?mode=wide` for wide mode, and `?speed=10` for ten times real time (`0`: as fast as possible).

`cargo test` runs the script natively. `npm test` in `web/` tests the worker protocol in Node, with the wasm replaced by a fake.

With [just](https://github.com/casey/just) 1.42 or later and [uv](https://github.com/astral-sh/uv) installed, `just ci` runs the checks that CI runs (zizmor's online audits only when `GH_TOKEN` is set), and `just dev` builds the wasm and starts the dev server. `just --list` shows the other recipes.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT) at your option.
