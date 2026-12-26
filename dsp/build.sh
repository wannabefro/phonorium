#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "${ROOT_DIR}/public/audio"

cargo build \
  --manifest-path "${ROOT_DIR}/dsp/Cargo.toml" \
  --release \
  --target wasm32-unknown-unknown

cp \
  "${ROOT_DIR}/dsp/target/wasm32-unknown-unknown/release/phonorium_dsp.wasm" \
  "${ROOT_DIR}/public/audio/phonorium_dsp.wasm"

ls -lh "${ROOT_DIR}/public/audio/phonorium_dsp.wasm"
