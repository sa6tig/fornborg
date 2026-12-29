# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

fornborg runs vardeFM in the browser as WebAssembly. The layout and the run commands are in
`README.md`; this file does not repeat them.

<!-- prettier-ignore -->
| Path | Role |
|---|---|
| `crates/fornborg-core` | Stations joined by the channel (`Pair`, laid out by a `Topology` in `pair.rs`; `Pair` also infers each burst's addressee, a stopgap until vardeFM exposes the next hop), `Session` and the `Scenario` impls; `Anatomy` (`anatomy.rs`) builds one burst with no session and measures it; `Probe` (`sensitivity.rs`) runs trials of the whole receiver, one burst each, the sequential test of their frame error rate against a target, and the knee search (`Knee`) that bisects CNR with that test; `bits.rs` is a stopgap copy of vardeFM's private burst bit layout, guarded by the sample-exact test `the_copy_s_carrier_values_modulate_to_the_modem_s_audio_sample_for_sample` in `anatomy.rs`, which must pass at every repin; `RxMon` (`rxmon.rs`) decodes bursts from received audio at an input rate from `MIN_INPUT_HZ` to `MAX_INPUT_HZ`, with no session; `resample.rs` and `calls.rs` are stopgap copies of vardeFM's private cubic `Resampler` and its connect call-sign parsing, each dropped once vardeFM exposes it, and the whole-session tests in `tests/rxmon.rs` guard the call-sign copy. Pure Rust, no I/O, no serde. `fornborg_core::scenarios()` in `lib.rs` is the one list of scenarios; the page reads it through the worker. |
| `crates/fornborg-wasm` | The only crate that knows about wasm-bindgen and JSON. The page sets a session's channel; its stations are always its scenario's `defaults().topology`. It also exports `Anatomy`, `RxMon`, the sensitivity view's `Probe` (runs and knee searches), and `levels()` for the level names without a modem. |
| `deploy/` | The Cloudflare Workers config and the npm package that locks wrangler; only the CI deploy job installs it. |
| `web/` | TypeScript, Preact and Vite. One Web Worker runs the simulation and the monitor; the page only draws. Captured audio goes from the capture worklet (`web/src/audio/capture-worklet.ts`) to the worker over a `MessageChannel`, never through the page. `web/src/baseline.json` is generated (`tools/baseline.py`); never edit it by hand. |

Dependency direction: `web` → `fornborg-wasm` → `fornborg-core` → vardeFM. Never the reverse.

## Development strategy

- The design plan (goals, decisions, the "Later" list) is kept by the owner outside this repo.
  Propose new or changed decisions in chat with tagged options; do not improvise a design change in
  code.
- Vertical first: get one path working end to end (core, wasm, worker, page) before broadening.
- No speculative generality: no frameworks, config knobs or settings UI until the plan calls for
  them.
- Logic belongs in vardeFM when vardeFM would also want it. fornborg copies a vardeFM piece only as
  a stopgap, says so in the copy's module doc, and drops it once upstream has it.

## vardeFM dependency

- `main` pins vardeFM to a commit on vardeFM's `master`. A branch may pin a vardeFM PR head while
  that PR is open; it merges only after repinning to `master`.
- All six `vardefm-*` entries in `Cargo.toml` carry the same rev. Bump them together, never one
  alone.
- At each repin, run `just baseline` and commit the new `web/src/baseline.json` with the bump; the
  CI step "Baseline matches the pinned vardeFM" fails until then. The recorded curves it holds
  measure the decoder alone, natively; the sensitivity view labels them apart from its live points
  (the whole receiver) and never presents the gap as a regression.
- For local work against `../vardeFM`, uncomment the `[patch]` recipe in `Cargo.toml` and never
  commit it. Check which branch the local checkout is on before relying on it.
- vardeFM's own tests and CI are not fornborg's concern. A vardeFM bug found here becomes an issue
  on vardeFM, drafted for the owner.

## wasm constraints

- Target `wasm32-unknown-unknown`, one thread. No `std::time::SystemTime`, `std::thread`,
  `available_parallelism`, files or sockets on any path the wasm build reaches.
- `getrandom` builds only with its `js` feature (set in `fornborg-wasm`). Seeds are always explicit;
  never draw entropy at run time.
- Determinism holds within one build only. Never compare a native run against a wasm run.
- Keep the wasm boundary narrow: plain numbers, strings and JSON, plus typed arrays for bulk data,
  never JSON: `Float32Array` for audio samples and for grids of levels, `Uint8Array` for grids of
  small codes such as cell roles. A grid's shape and meaning travel beside it as JSON metadata. The
  core stays free of wasm-bindgen and serde.
- The worker owns the clock and pacing; the core is stepped and never sleeps.

## Checks

The CI checks must pass before merge. Run `just ci` before declaring a branch ready, and keep the
`justfile` and `ci.yml` in step.

- Bump `rust-toolchain.toml` on purpose, in its own PR, and fix what the new clippy finds there.
- Run `just fmt` after editing. A Markdown table too wide to pad gets `<!-- prettier-ignore -->`
  above it.
- Visual changes to the page are checked in the browser (dev server `npm run dev`); say what was
  looked at.

## Supply chain

- Pin a new action to a full commit SHA with the version in a comment; the repository refuses tag
  refs. The workflow-level `permissions: contents: read` stays; a job widens it only when it needs
  more. `actions/checkout` sets `persist-credentials: false`.
- Fix zizmor's findings rather than silencing them.
- Dependabot skips the `vardefm-*` crates, `rust-toolchain.toml`, and the tool versions pinned in
  `ci.yml` and the `justfile`; bump those by hand.
- A RustSec advisory blocks every deploy. Update or replace the affected crate; an `ignore` entry in
  `deny.toml` needs a reason and the owner's approval.

## Hosting

The response headers and their reasons are in `web/public/_headers` and `deploy/README.md`.

- Load nothing from another origin: no fonts, scripts or embeds from a CDN. Links to other sites are
  fine.
- The Content Security Policy forbids inline styles: set them through the DOM (`el.style`, Preact
  `style={}`), never as an inline `<style>` or a `style="..."` string in `innerHTML`. The dev server
  does not send the policy, so check new resources with `npm run preview`.

## Git workflow

- One branch per task off `main`. The owner reviews the PR and squash-merges. `main` takes changes
  only through PRs; GitHub enforces it.
- The PR description follows `.github/PULL_REQUEST_TEMPLATE.md`.
- Commit title of at most 72 characters, imperative; body 0-3 lines plus trailers: what changed and
  why. A title must make sense in `git log` a year from now: no PR numbers in titles (fine in the
  body).
- A new dependency, Rust or npm, needs a one-line justification in the commit body. Prefer none.
- Commit messages, PR descriptions and issues are read by people who saw none of the work behind
  them. Make each one stand on its own:
    - Name only what a reader of the repository can open: files, types, commits, issues and PRs in
      this repo or vardeFM, and public links. Never cite the owner's plan, a design mockup or
      canvas, a chat, a session, a notes folder or a local path.
    - Never use labels that only had meaning while the work was planned or reviewed, such as option
      tags (`4B`, `muted_orange`), deliverable ids (`D1`) or review finding numbers. Say the
      decision itself in plain words, and its reason when the code does not show it.
    - Before running `git commit`, `gh pr create`/`gh pr edit` or `gh issue create`, reread the text
      as someone who has only the repository and the diff, and rewrite anything they could not
      follow.

## Issues

- Known weaknesses (shortcut, unvalidated constant, coverage gap, unhandled failure mode) and small
  ideas go on the GitHub issue tracker, not in code comments or local files.
- Weaknesses follow `.github/ISSUE_TEMPLATE/weakness.md` and carry the `weakness` label.
- Claude drafts the issue; the owner approves before it is filed.
- Issue text stands on its own, as the Git workflow section says for commits and PRs.
- Fix in the same branch when in scope, and reference the issue in the fixing commit.

## Rust style

- Same `rustfmt.toml` as vardeFM.
- `#![forbid(unsafe_code)]` in every crate.
- No `unwrap`/`expect` in library code unless an invariant is proven, marked `// invariant: ...`.
  Bad input from the page is an error (`JsError`), never a panic. Tests may unwrap.
- Unit tests in `#[cfg(test)] mod tests` in the same file; whole-session tests in `tests/`. Test
  names state the behaviour.
- Timestamps `t` cross the wasm boundary as `f64` seconds. Every other numeric field names its unit
  (`seconds`, `snr_db`).

## TypeScript style

- `strict` in `tsconfig.json` stays on. No `any`.
- Messages between worker, page and audio worklet are typed in `web/src/messages.ts`, the single
  place that defines them.
- The monitor's input is decoded only by `web/src/wav.ts`, never `decodeAudioData`, which resamples
  in a browser-dependent way. A live input runs at the `AudioContext`'s default rate, which the
  browser picks; the core resamples.
- Audio plays through an `AudioWorklet` in `web/src/audio/`. Its logic lives in plain classes and
  functions without Web Audio globals (`ring.ts`, `mix.ts`), tested with vitest; the processor stays
  a thin wrapper. The same goes for the page's hold queue (`web/src/hold.ts`): while sound plays,
  the timeline and the log read only from what it releases. The core always makes both channels,
  interleaved; the worklet applies the read rate (2 at 2x), mono and the fixed stereo crossfeed, and
  the page switches rate and mono with no message to the worker.
- The worker protocol is tested with vitest in Node, in `web/src/worker.test.ts` and
  `web/src/engine.test.ts`, with the wasm module and the `Worker` replaced by fakes. A change to
  `worker.ts` or `engine.ts` keeps them passing and adds a case for a new path.
- Preact function components with `@preact/signals` for state. No other UI library, no CSS
  framework.
- Drawings (SVG, canvas) stay imperative: a component owns the element and redraws it in an effect.
- One stylesheet, `web/src/style.css`. Colours, type sizes and spacing come from its custom
  properties (Solarized, dark first, light when the OS asks); only one-off layout sizes, such as a
  max width or a swatch, stay literal. No colour literals in components or drawings: SVG elements
  get classes that the stylesheet colours. A canvas cannot use classes, so a canvas drawing reads
  its colours, colour-map stops included, from custom properties with `getComputedStyle`, and
  redraws when the colour scheme changes (`readPalette` in `web/src/components/burst-draw.ts`). A
  missing or unreadable property is logged once and the canvas draws nothing, rather than drawing in
  a stale colour.
- Failure marks never rely on hue alone: a lost burst is also hatched and outlined, solid or dashed.
- The timeline judges a burst only at its addressee (`addressee` on a tx event). The `hears`
  relation is for drawing: which lanes get decode marks.
- One view per hash route, registered in `web/src/app.tsx`. Views open sessions and ask for bursts
  only through `web/src/engine.ts`, and close sessions on unmount.

## Comments

- Comments explain only non-obvious constraints (a rejected alternative, a wasm limit, something
  derived by hand).
- Never narrate history or the diff ("renamed from", "this refactor"); write as if the code always
  looked this way.
- Comments and docstrings are for humans. Notes for future Claude sessions belong in this file.
- Never cite the owner's plan, a mockup, a chat or option tags in a comment; state the constraint
  itself.
- In prose and log messages, put a space between a number and its unit, and before `%`.

## Docs

- Update docs in the same branch as the change they describe, never as a follow-up: `README.md`,
  `deploy/README.md` and this file. Stale docs are worse than none.
- **No type duplication.** Name the type and its file; never copy its fields into prose. Document
  only what the type cannot express: units, tolerances, failure behaviour, deliberate omissions.
  **Why:** copied fields go stale silently the moment the type changes.
- No line numbers in docs; refer to file plus item name.
- Prose: plain English, short sentences, active voice. Mermaid for graphs, tables for layouts and
  mappings. No marketing tone, no emoji.
