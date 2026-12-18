# Command index for fornborg. `just --list` shows the recipes.
# Needs rustup, wasm-pack, Node, uv and just on PATH.

set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-Command"]

default:
    @just --list

# The checks in .github/workflows/ci.yml; keep the two in step. The halves run at the same time, so
# their output interleaves; each failing step still names itself.
[parallel]
ci: ci-rust ci-web zizmor

# Rust half of the CI
ci-rust: fmt-check clippy test-rs

# Web half of the CI: clean install, wasm build, type check and bundle, worker protocol tests
ci-web: npm-ci wasm build-web test-web

fmt-check:
    cargo fmt --all --check

clippy:
    cargo clippy --workspace --all-targets --locked -- -D warnings
    cargo clippy -p fornborg-wasm --target wasm32-unknown-unknown --locked -- -D warnings

test-rs:
    cargo test --workspace --locked

# Lint the workflows and Dependabot config, at the zizmor version ci.yml pins
zizmor:
    uvx zizmor@1.33.1 .

[working-directory: 'web']
npm-ci:
    npm ci

# Build the wasm package into web/pkg
[working-directory: 'web']
wasm:
    npm run wasm

[working-directory: 'web']
build-web:
    npm run build

[working-directory: 'web']
test-web:
    npm test

# Vite dev server, after a fresh wasm build
[working-directory: 'web']
dev: wasm
    npm run dev
