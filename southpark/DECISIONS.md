# Decision log: South Park, January 2000

Each accepted layer change gets one line: date, layer, what changed, why, and the measured numbers before → after (draw calls, triangles, ms on the shots machine). Failed tries are logged too.

| Date | Layer | Change | Why | Before → after |
|---|---|---|---|---|
| 2026-12-25 | infra | three r188 WebGPURenderer, Rapier wasm as an asset | research stack; base64 wasm was 4 MB | main.js 5.4 MB → 1.4 MB (359 KB gz) |
| 2026-12-25 | infra | bare `three` resolved to the WebGPU build | add-ons pulled in a second copy of three | +161 KB avoided |
| 2026-12-25 | 2 Real materials | 14 Poly Haven CC0 sets → KTX2 | real photo PBR replaces flat colours | download 4.48 MB (high), GPU ≈ 50 MB |
