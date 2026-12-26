# Phonorium

A zero-server miniature acoustic diorama and foley tape-loop workbench running entirely in the browser, showcasing the late-2026 web platform.

## Routes

- `/` — Interactive landing stage (*Rain on Brass*) and scroll-driven architectural teardown
- `/bench/` — Live 3D acoustic workbench with customizable `<select>`, anchored native Popovers, HTML-in-Canvas J-card, 2s foley capture, WebCodecs MP4/WebM export, and serverless WebRTC jam rooms
- `/archive/` — Local-first OPFS cassette shelf with `.phonorium` import/export and compressed `#patch=` link sharing
- `/xray/` — Live browser capability matrix and interactive micro-benchmarks

## Architecture Highlights

- **Graphics**: Three.js (`three/webgpu` + `three/tsl`) with procedural hinoki wood grain, 8-slot shallow-water ripple heightfield, automatic WebGL 2 fallback, and Chrome 157+ `content="drawable"` HTML-in-Canvas J-card projection
- **Audio**: Zero-dependency `#![no_std]` Rust 1.100 physical-modeling DSP compiled to `public/audio/phonorium_dsp.wasm` (15.4 KB, 0 imports) running on a 128-sample `AudioWorklet` thread with HRTF spatial panning and a stereo micro-cassette tape loop
- **Storage, Export & P2P**: Synchronous OPFS worker, `CompressionStream('deflate-raw')` URL hashes, Mediabunny WebCodecs export (`MediaRecorder` fallback), and `@trystero-p2p/nostr` + `yjs` collaborative jam rooms
- **UI**: Baseline 2026 HTML & CSS (`@view-transition`, `animation-timeline: scroll()/view()`, `light-dark()`, `contrast-color()`, `oklch(from ...)`, `appearance: base-select`, `popover`, `commandfor`, `anchor-name`)
- **Opt-In Local AI**: Lazy-loads `@huggingface/transformers@4.3.2` from jsDelivr (with `Cross-Origin-Resource-Policy: cross-origin`) only when *Transcribe Memo* is clicked, routing Safari/iOS WebKit to single-threaded WASM

## Local Development

```bash
npm install
npm run dev      # http://127.0.0.1:4173/ (COOP/COEP headers enabled)
npm test         # Run Vitest unit tests (WASM DSP, physics, patch codec)
npm run typecheck
npm run build    # Output to dist/
```

To recompile the Rust WASM DSP binary (requires Rust + `wasm32-unknown-unknown` target; the prebuilt `public/audio/phonorium_dsp.wasm` is already committed):

```bash
npm run build:dsp
```

## Cloudflare Pages Deployment

- **Build command**: `npm run build`
- **Build output directory**: `dist`
- **Node version**: `22` (configured via `.node-version`)
- **COOP/COEP headers**: Included via `public/_headers` (also mirrored in `vercel.json`)
