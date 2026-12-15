# C19 · Join code, room crypto, padding steps, bundle ordering: decisions and residue

Chunk `chunk/35-join-code-crypto`, issue #35. Plan item: `.ai/plan-v0.2.md` C19. Spec:
`.ai/reports/35-join-code-crypto-spec.md` (L0's readings H1-H9 bind). Residue taken: R7-02, R7-10,
R7-11 (`residue/stage7-preflight.md`); deviation D2-22 (the MQTT half of R7-02's detection is C20's).

## Decisions recorded in `.gvp/`

- **design:D227 · Padding steps and encoding (R7-02; spec H3).** Steps are powers of two in wire
  bytes, the smallest `OP_STEP = 1024` (the one stated op constant); a payload of `n` bytes lands on
  the smallest step holding `4 + n + 28`. Encoding: 4-byte big-endian length, payload, zeros to
  `step − 28`; unpad refuses a length past the buffer. `paddedSize` (core) is what `trip build` and
  C20's `trip push` check the budget on. Code: `packages/core/src/padding.ts`.
- **design:D228 · The rebase generation's name and source of truth (R7-11; spec H5).** An optional
  integer `generation` (≥ 0, absent = 0) in each user's `state/watermark.json`; the fold carries it,
  `rebaseWatermark` resets the counts with `generation + 1`. The bundle's top-level `generation`
  (max over users) and `watermark` (keyed by data-dir path) derive from `files`, so `version` covers
  them and `format` stays 1; `checkBundleOrdering` rejects a bundle whose fields disagree with its
  files; `compareBundles` orders generation, then watermark sum, then git. No travel-data file
  change at merge. Code: `schema/watermark.json`, `packages/core/src/bundle.ts`, `fold.ts`.

## Implementer's choices (Claude's reasoning)

- **C19-I1 · The allowlist moved to core keeps the app's error type.** Core's `toOrigin` and
  `buildAllowlist` throw `AllowlistError`; the app's deploy step wraps them and rethrows the same
  message as `DeployConfigError`, so its tests and callers are unchanged. Core can't import the
  app's error class, and a shared base class would invert the dependency.
- **C19-I2 · `compareBundles` with both candidates from one source** returns the first argument on
  a full tie (the design's tie rule names git against MQTT only); deterministic, never random.
- **C19-I3 · Host matching** follows CSP3's scheme-part rule (`http` admits `https`/`ws`/`wss`,
  `https` admits `wss`, `wss` admits `https`, `ws` admits all four) and the port rule (an entry
  without a port admits only the URL scheme's default port). `'self'` admits no override.
