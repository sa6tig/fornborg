# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

fornborg runs vardeFM in the browser as WebAssembly. The layout and the run commands are in
`README.md`; this file does not repeat them.

<!-- prettier-ignore -->
| Path | Role |
|---|---|
| `crates/fornborg-core` | Station pair, `Session` and the `Scenario` impls; `Anatomy` (`anatomy.rs`) builds one burst with no session and measures it; `bits.rs` is a stopgap copy of vardeFM's private burst bit layout, guarded by the sample-exact test `the_copy_s_carrier_values_modulate_to_the_modem_s_audio_sample_for_sample` in `anatomy.rs`, which must pass at every repin. Pure Rust, no I/O, no serde. `fornborg_core::scenarios()` in `lib.rs` is the one list of scenarios; the page reads it through the worker. |
| `crates/fornborg-wasm` | The only crate that knows about wasm-bindgen and JSON. |
| `deploy/` | The Cloudflare Workers config and the npm package that locks wrangler; only the CI deploy job installs it. |
| `web/` | TypeScript, Preact and Vite. One Web Worker runs the simulation; the page only draws. |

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

CI (`.github/workflows/ci.yml`) runs the checks on every PR, and they must pass before merge. The
`justfile` recipe `ci` runs the same checks locally. Run `just ci` before declaring a branch ready,
and keep the `justfile` and `ci.yml` in step. CI does not use `just`.

- `rust-toolchain.toml` pins the Rust version for local builds and CI, so a new release's lints
  cannot turn CI red on an unrelated PR. Bump it on purpose, in its own PR, and fix what the new
  clippy finds there.
- `[profile.dev] opt-level = 2` is deliberate: at opt-level 0 the LDPC decode makes `cargo test` far
  too slow.
- Prettier (`.prettierrc.json`) formats `web/` and the Markdown files at the root, in `.github/` and
  in `deploy/`, and rewraps their prose, including text in JSX, at 100 columns. Run `just fmt` (or
  `npm run fmt` in `web/`) after editing; CI runs `npm run fmt-check`. A Markdown table too wide to
  pad gets `<!-- prettier-ignore -->` above it. Rust is rustfmt's.
- Visual changes to the page are checked in the browser (dev server `npm run dev`); say what was
  looked at.

## Supply chain

- Actions are pinned to a full commit SHA with the version in a comment; the repository refuses tag
  refs. Jobs get `permissions: contents: read` unless they need more, and `actions/checkout` sets
  `persist-credentials: false`.
- The `Workflow lint` job runs zizmor on the repository's workflows and Dependabot config. Fix its
  findings rather than silencing them.
- Dependabot (`.github/dependabot.yml`) proposes grouped weekly updates for actions, cargo and npm
  (`web/` and `deploy/`), only for releases at least 7 days old. It skips the `vardefm-*` crates,
  `rust-toolchain.toml`, and the zizmor, wasm-pack and cargo-deny versions in `ci.yml`, which are
  bumped by hand.
- The `Rust advisories` job runs `cargo deny check advisories` (config in `deny.toml`) against the
  RustSec database, on every PR and weekly on a schedule, since a new advisory can turn any branch
  red. Update or replace the affected crate; an `ignore` entry in `deny.toml` needs a reason and the
  owner's approval.
- The `deploy` job in `ci.yml` runs only on pushes to `main`, after the checks pass. It builds
  afresh with no cache and takes no artifact from other jobs. wrangler comes from the lockfile in
  `deploy/`, installed with `--ignore-scripts`. Its Cloudflare secrets live in the `production`
  environment, not as repository secrets; the environment's branch rule is set in the GitHub
  settings, as `deploy/README.md` describes. It also needs the `Rust advisories` job, so a new
  advisory blocks every deploy, urgent fixes included, until the crate is updated or ignored.

## Hosting

- The page is served cross-origin isolated (COOP and COEP). `web/public/_headers` is the one copy of
  the response headers; `web/vite.config.ts` reads it for the dev and preview servers. Load nothing
  from another origin: no fonts, scripts or embeds from a CDN. Links to other sites are fine.
- `_headers` also sets a strict Content Security Policy: no inline scripts or styles, no `eval`
  (only `'wasm-unsafe-eval'`), no `data:` or `blob:` URLs. Set styles through the DOM (`el.style`,
  Preact `style={}`), never as an inline `<style>` or a `style="..."` string in `innerHTML`. The
  preview server sends the policy; the dev server does not, so check new resources with
  `npm run preview`.
- Cloudflare features that inject scripts into the page stay off for the zone; the policy blocks
  them.

## Git workflow

- One branch per task off `main`. The owner reviews the PR and squash-merges. `main` takes changes
  only through PRs; GitHub enforces it.
- The PR description follows `.github/PULL_REQUEST_TEMPLATE.md`.
- Line endings are LF in the repository (`.gitattributes`); `.editorconfig` sets the rest.
- Commit title of at most 72 characters, imperative; body 0-3 lines plus trailers: what changed and
  why. A title must make sense in `git log` a year from now: no PR numbers in titles (fine in the
  body).
- A new dependency, Rust or npm, needs a one-line justification in the commit body. Prefer none: the
  page's only runtime npm dependencies are `preact` and `@preact/signals`.
- Never commit build output (`target/`, `web/pkg/`, `web/dist/`, `web/node_modules/`,
  `deploy/node_modules/`).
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
- Audio plays through an `AudioWorklet` in `web/src/audio/`. Its logic lives in plain classes and
  functions without Web Audio globals (`ring.ts`, `mix.ts`), tested with vitest; the processor stays
  a thin wrapper. The same goes for the page's hold queue (`web/src/hold.ts`): while sound plays,
  the timeline and the log read only from what it releases. The core always makes both channels,
  interleaved; the worklet applies the read rate (2 at 2x), mono and the fixed stereo crossfeed, and
  the page switches rate and mono with no message to the worker. The worklet is loaded through a
  `?worker&url` import: the dev server serves it as an ES module with imports, and the build bundles
  it into one file.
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
