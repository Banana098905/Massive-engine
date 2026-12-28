> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# MASSIVE ENGINE 3.0 — source package

This archive contains the 3.0.0 source tree, documentation, examples, build scripts, tests, the built `dist/` bundle, and the handover documents.

`dist/` and the root `massive-engine.js` / `massive-engine.mjs` files were generated from this source with `npm run build` (esbuild is the only development dependency).

Verification at handover:
- Unit tests: 426/426 passing in the final run (two streaming tests are environment-sensitive and can fail under heavy CPU load; this reproduces on the untouched baseline).
- Browser tests (Chromium + SwiftShader): `run.mjs` 57 of 58 passing (one intermittent GL error; that test passes 10/10 standalone), `run15.mjs` 13 passing.
- Real GPU, Firefox, Safari, mobile, Studio and BLOCKCRAFT integration remain unverified.

See `README.md`, `DEVELOPMENT_REPORT.md`, `ARCHITECTURE.md`, `RENDERER_ARCHITECTURE.md`, `API_INVENTORY.md`, `FEATURE_MATRIX.md`, `TEST_REPORT.md`, `KNOWN_ISSUES.md`, and `NEXT_ROADMAP.md`.

The project license remains `UNLICENSED` until the owner chooses and adds a license.
