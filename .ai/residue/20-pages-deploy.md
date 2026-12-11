# C16 · Pages deploy and the outside-sends list check: rulings and residue

Chunk `chunk/20-pages-deploy`, issue #20. Plan item: `.ai/plan-v0.1.md` "C16" (line ~878). Spec:
travel-data `docs/design/v0/DESIGN.md` §10 (lines 705-801: CSP, one build per config,
`version.json`), §10.1 (deployment config), §10.2 (the outside-sends list, lines 803-827);
BUILD §8 C16 row; `.ai/gates.md` rows `csp-goldens` and `outside-sends`; residue R-04, R-12
(`residue/stage3.md`), R4-07, R4-13, R4-30 (`residue/stage4.md`), R6-01, R6-04
(`residue/stage6-preflight.md`).

## L0 rulings (spec gate, 2026-12-10)

Choices the spec leaves open, ruled by L0 before test-first. Workers follow them; a worker that finds
one wrong says so in its result rather than silently diverging.

- **C16-R1 · The per-config build's interface (R4-13: the guess taken).** The build reads one
  environment variable, `TRIP_CONFIG`, holding the **path** of the assembled `config.json`; unset or
  empty means the empty config. Both `build` and `build:test` go through it (so the empty-config test
  build and the production build share one path; R6-04). A separate assembler,
  `scripts/deploy/assemble-config` (node, no deps beyond the repo's), builds that file from the
  repository variables named in plan C16 (`TRAVEL_APP_CONFIG` overrides all; else `SOURCE_REPO`,
  `APP_NAME`, `APP_SHORT_NAME`, `APP_THEME_COLOR`, `EXTRA_HOSTS`, `RELAY_URL`, `RELAY_TOPIC_ROOT`,
  `PUSH_SENDER_URL`, `VAPID_PUBLIC_KEY`), validates it against `schema/deploy-config.json` and writes
  it to a path argument. `SOURCE_REPO` maps to `source: {kind: "github", repo, branch: "bundle"}`.
  An unset variable leaves its key out. `EXTRA_HOSTS` is a comma/whitespace-separated host list.
  `pages.yml` and `self-host.yml` call the assembler, then the build with `TRIP_CONFIG` (replacing
  the stage-0 `TRIP_DEPLOY_CONFIG`).
- **C16-R2 · Where the build-time code lives.** Pure functions (config validation and defaults, the
  allowlist, the CSP string, the outside-sends check, the manifest, `version.json`) in
  `packages/app/src/deploy/` (node-side; imported by `vite.config.ts`, never by the browser bundle),
  so `*.golden.test.ts` and unit tests run under the existing vitest projects.
- **C16-R3 · The empty config** is `{}` (every block optional, `v` optional, default 1). Schema
  public defaults apply to `seeders` and `tiles` (DESIGN §10.1's example values for those blocks)
  and the `github` source adapter's host is always in the allowlist (pairing can enter a GitHub
  source under any config). Nothing else is defaulted.
- **C16-R4 · The allowlist and the CSP.** Allowlist = `'self'` + the github adapter host + the
  seeders' and tiles' hosts (defaults or overrides) + the origins of `relay.url` and
  `push.senderUrl` + `extraHosts` + each plugin's `meta.hosts` and `config.plugins[].hosts`. Origins
  keep their scheme where the config gives one (a `wss` relay stays `wss`); bare hosts become
  `https` origins. `connect-src 'self'` plus every allowlisted origin; `img-src 'self' data: blob:`
  plus the tiles origin; other directives exactly as DESIGN §10's policy. Sorted and de-duplicated,
  so the CSP is deterministic.
- **C16-R5 · The inline boot script.** DESIGN §10's policy names `'sha256-<boot-script>'`, and the
  golden row asks for the hash assertion, so the build emits **one** small inline boot script in
  `index.html` (no host, no config value) and the CSP names its sha256. Its job: if the app's module
  script fails to load, replace the content of `#app` with a plain message pointing at `#/safe`
  (implementer keeps it short; it must not race a normal boot). The golden replaces the hash value
  with a placeholder; a separate assertion recomputes sha256 over the emitted script text and checks
  the CSP names exactly that.
- **C16-R6 · The outside-sends list and coverage (R-04: the guess taken).**
  `defaults/outside-sends.json`, validated by `schema/outside-sends.json`, one entry per DESIGN §10.2
  table row, `{id, party, hosts, when, reads, status}`; `hosts` holds config keys or schema defaults
  (`self`, `source`, `relay.url`, `push.senderUrl`, `seeders.photon`, `seeders.nominatim`,
  `seeders.openMeteo`, `tiles`) plus two coverage keys: `extraHosts` and `plugins`, each on its own
  entry (status `named-limit`). `source` covers the source adapter's declared host. The check: every
  allowlist host must trace to a key some entry's `hosts` names; the build fails otherwise, naming
  the host and its source. The four bite cases (one per host source: a config key, the source
  adapter's host, `extraHosts`, a plugin host) each remove the covering key from a copy of the list
  and expect the failure.
- **C16-R7 · Goldens (R4-30: the guess taken).** Two golden pairs (CSP + manifest): the empty config
  and the example-values config. The example-values config is DESIGN §10.1's example (example.org
  hosts, `someone/travel-data`, branch `bundle`), kept as a fixture in travel-app; it must pass the
  genericness gate. No deployment's real values anywhere in travel-app.
- **C16-R8 · `version.json`.** `{version, describe, sha, builtAt}`: `version` from the newest tag
  matching `vX.Y.Z` reachable from HEAD (`null` with none), `describe` from
  `git describe --tags --always`, `sha` the full HEAD sha, `builtAt` ISO 8601 UTC. No config value.
  Both workflows check out with `fetch-depth: 0`.
- **C16-R9 · The empty-config scan.** Over the production `dist/` of an empty-config build: every
  URL host in any emitted file must be an allowlist host of the empty config (the schema defaults),
  else fail naming file and host. Known non-network strings (such as XML namespace URIs, if any
  appear) go in an explicit, commented exception list in the scan script, never a broad pattern.
- **C16-R10 · The runtime config.** The app fetches `./config.json` at start (relative path,
  design:D187); a missing, unreadable or invalid file is the empty config and the app boots
  normally. `source` prefills the pairing form's repo and bundle branch (C15's `prefill` input).
  Ops keep going to the repo's default branch read at pairing (C15-06), never to `source.branch`.
- **C16-R11 · Out of scope, recorded:** the nginx-include CSP headers for self-host (DESIGN §10
  "On a self-host deploy"); runtime rejection of overrides naming non-allowlisted hosts (DESIGN §10
  "Overrides may only name allowlisted hosts"); both wait for the first item that needs them (a
  self-host deploy; the relay and join codes in phase 2).

## Residue and decision candidates found during the chunk

(Appended by L0 from workers' results.)

- **R6-04 record · what the test build differs by.** The test build (`--mode test`, `dist-test/`)
  and production share the per-config build path; they differ only in the `__TRIP_TEST__`
  branches: `src/main.ts` installs the page's test bridge (face B); `src/sw.ts` answers face B's
  service-worker messages (start info, world clock); `src/pairing.ts` sets the GitHub source's
  `apiBase` to the same-origin `/gh` mock, and `src/source-github.ts` honours `apiBase` only in the
  test build. The comments in `vite.config.ts`, `deploy-runtime.spec.ts` and the
  `deploy-build.spec.ts` bridge test (renamed) now say so (C16 review SF1).
- **C16-R7 fixture extends DESIGN §10.1's example.** `tests/fixtures/deploy/example-config.json`
  adds one `extraHosts` entry (`maps.example.org`) and one `plugins` entry (the built-in
  `@trip/core-plugins` with `hosts: ["seed.example.org"]`) to §10.1's example, so the example
  golden has every host source present (R4-30; C16 review SF2). The example CSP golden gained
  both origins; the manifest golden is unchanged.
- **Out of scope · loading external plugin packages' meta.** v0.1 builds in only its own plugins:
  the build fails when `config.plugins[].package` names a package that isn't a built-in
  descriptor, rather than accepting it and never reading its `meta.hosts` (C16 review SF3).
  Reading an external package's descriptor at build time waits for the first external plugin.
- **Host restriction in both layers (C16 review SEC-1).** Every URL-valued config key's host is
  `[A-Za-z0-9.-]` with an optional port in the schema, and `toOrigin` refuses any other host or
  scheme (http(s)/ws(s) only) from every source, plugin `meta.hosts` included, so a value that
  bypasses the schema still can't put a wildcard or a CSP metacharacter in the policy.
- **Genericness exact-URL entries (C16 review SEC-2).** An `identifiers.txt` entry holding `://`
  allows that exact URL only. Five of the scan's seven non-network URLs are listed that way, and
  the three whole-host entries added for them are gone; the two JSON Schema ids still pass through
  the older whole-host entry for that site, which predates C16 (round-2 nit C16R2-SF-1, deferred).
- **Deferred · scan gaps (round-2 nit C16R2-SEC-1).** The empty-config scan's URL pattern stops
  the host at `@`, so a userinfo URL whose decoy is an allowed host passes, and it needs literal
  `//`, so a JSON-escaped `:\/\/` URL passes. Both predate the fix round; the CSP still blocks such
  a request at run time.
- **Deferred · SF4, the boot script's behaviour.** No test shows that `BOOT_SCRIPT` swaps `#app`
  for a `#/safe` pointer on a failed module load, or that it doesn't race a normal boot. The repo
  has no DOM test environment (no happy-dom/jsdom), and the e2e budget is nearly spent.
- **Genericness gate · URL pattern.** The genericness gate's URL pattern takes a trailing `;` or
  `,` as part of the host, which is why the CSP golden puts one directive per line.
- **e2e budget.** `test:e2e` took 315 s of 333 s at C16's ci-checks (302 s before C16). Still
  under budget; the next chunk adding journeys should re-measure (1.25x a full-suite run, in
  `.ai/gates.md`'s `test:e2e` row and `scripts/test-tier`) or add parallelism.
- **Workers' hypotheses (C16).** The precache now includes `manifest.webmanifest` and
  `config.json`; relative `TRIP_CONFIG`/`TRIP_OUTSIDE_SENDS`/`TRIP_OUT_DIR` resolve against
  `INIT_CWD`; the gates load the TS deploy code via vite's `runnerImport`; `csp-goldens` with no
  args builds into a scratch dir; `version` keeps its `v`, semver-ordered, pre-releases ignored;
  the manifest's `background_color` follows `themeColor` (default `#1f4e79`); an unknown top-level
  config key is refused; the tiles origin is in `connect-src` as well as `img-src`; every
  `config.plugins[].hosts` joins; empty-string variables count as unset.
