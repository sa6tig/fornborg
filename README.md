# fornborg

vardeFM in the browser. Two stations, A and B, run over vardeFM's simulated FM channel in a Web Worker and play a scenario: A calls B, sends a text and disconnects, over a clean channel, a marginal one or a fading one at walking, town and highway speed, with 10 KiB instead of a short text, or to a B that does not answer. The page draws each burst on a timeline, with a strip above each station's lane where its busy detector hears the channel busy (left out under its own bursts, when its receiver does not run), and prints the log.

| Path | What |
|---|---|
| `crates/fornborg-core` | The station pair, a session that takes host input, and the scenarios that drive it. No I/O. |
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

Open the address Vite prints. The page opens on `#/demo`. Pick a scenario: its description shows next to the picker, and its defaults load into the mode, CNR and burst detector controls, which can then be changed. The scenario's fading and seed have no control and always apply. Press Run. The speed, from real time to as fast as possible, can also change while the session runs. With Sound set to mono or stereo, the page plays what a receiver on the channel hears, at 1x and 2x only, and the timeline and the log follow the sound. 2x plays at twice the pitch. Stereo puts A's transmissions on the left and B's on the right, with 20 % of each also on the other side. When a run ends, the log sums up its goodput: the payload bytes that reached each host, and the rate in bits per second over the data phase (from the sender's first burst with codewords to the last byte delivered) and over the whole run. While a run goes, the Run button reads Stop; it ends the run early and sums up its goodput up to the simulated time the worker had reached.

`cargo test` runs the scenarios natively and checks that each reaches the outcome it is meant to show. `npm test` in `web/` tests the worker protocol in Node, with the wasm replaced by a fake, the audio player's ring buffer, the queue that holds events until their sound has played, how a picked scenario's defaults load into the controls, and the goodput summary.

With [just](https://github.com/casey/just) 1.42 or later and [uv](https://github.com/astral-sh/uv) installed, `just ci` runs the checks that CI runs (zizmor's online audits only when `GH_TOKEN` is set), and `just dev` builds the wasm and starts the dev server. `just --list` shows the other recipes.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT) at your option.
