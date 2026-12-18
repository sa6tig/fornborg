# fornborg

vardeFM in the browser. Two stations, A and B, run over vardeFM's simulated FM channel in a Web Worker and play a fixed script: A calls B, sends a text and disconnects.

| Path | What |
|---|---|
| `crates/fornborg-core` | The station pair and the script. No I/O. |
| `crates/fornborg-wasm` | wasm-bindgen wrapper. |
| `web/` | Vite page and worker. |

vardeFM is a git dependency pinned in `Cargo.toml`.

## Run

Needs the `wasm32-unknown-unknown` Rust target, `wasm-pack` and Node.

```sh
cd web
npm install
npm run wasm
npm run dev
```

Open the address Vite prints and press Run. Add `?mode=wide` for wide mode.

`cargo test` runs the script natively.
