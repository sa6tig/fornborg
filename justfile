# Command index for fornborg. `just --list` shows the recipes.
# Needs just 1.42 or later (`[parallel]`), rustup, wasm-pack, cargo-deny, Node and uv on PATH.

set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-Command"]

# npm.cmd, because PowerShell would pick npm.ps1, which the default execution policy refuses to run
npm := if os() == "windows" { "npm.cmd" } else { "npm" }

default:
    @just --list

# The checks in .github/workflows/ci.yml; keep the two in step. The parts run at the same time, so
# their output interleaves; each failing step still names itself. The cargo builds share one target
# directory and wait for each other, so the overlap gained is mostly npm and zizmor.
[parallel]
ci: ci-rust ci-web advisories zizmor

# Rust half of the CI
ci-rust: fmt-check-rs clippy test-rs baseline-check

# Check Cargo.lock against the RustSec advisory database. Install cargo-deny at the version ci.yml
# pins.
advisories:
    cargo deny --locked check advisories

# Web half of the CI: clean install, Prettier, wasm build, type check and bundle, web tests
ci-web: npm-ci fmt-check-web wasm build-web test-web

fmt-check-rs:
    cargo fmt --all --check

clippy:
    cargo clippy --workspace --all-targets --locked -- -D warnings
    cargo clippy -p fornborg-wasm --target wasm32-unknown-unknown --locked -- -D warnings

test-rs:
    cargo test --workspace --locked

# Convert vardeFM's recorded level points (perf/levels.toml) at the pinned rev into
# web/src/baseline.json, for the sensitivity chart. Run it at each repin and commit the result.
baseline:
    uv run --no-project --python ">=3.11" tools/baseline.py
    cd web; {{npm}} exec -- prettier --write src/baseline.json

# Fail if web/src/baseline.json differs from a fresh conversion at the pinned rev
baseline-check:
    uv run --no-project --python ">=3.11" tools/baseline.py --check

# Lint the workflows and Dependabot config, at the zizmor version ci.yml pins. Without GH_TOKEN set,
# zizmor skips its online audits (impostor commits, known-vulnerable actions, ref confusion), which
# CI runs with the workflow's token; `GH_TOKEN=$(gh auth token)` runs them here too.
zizmor:
    uvx zizmor@1.33.1 .

[working-directory: 'web']
npm-ci:
    {{npm}} ci

# Format everything: Rust with rustfmt; the web code and the Markdown with Prettier
fmt: fmt-rs fmt-web

fmt-rs:
    cargo fmt --all

[working-directory: 'web']
fmt-web:
    {{npm}} run fmt

[working-directory: 'web']
fmt-check-web:
    {{npm}} run fmt-check

# Build the wasm package into web/pkg
[working-directory: 'web']
wasm:
    {{npm}} run wasm

[working-directory: 'web']
build-web:
    {{npm}} run build

[working-directory: 'web']
test-web:
    {{npm}} test

# Vite dev server, after a fresh wasm build
[working-directory: 'web']
dev: wasm
    {{npm}} run dev
