# Glossary: what words mean here

**The canonical glossary is travel-data `docs/design/v0/GLOSSARY.md`.** It wins over DESIGN on
wording, and a term changes there first, then everywhere else in the same change (GLOSSARY header).
The full order: BUILD, then the `.gvp/` library on decisions, then GLOSSARY on wording, then DESIGN
(`CLAUDE.md`; DESIGN header; GLOSSARY header).
travel-app's `docs/GLOSSARY.md` is a generated, scrubbed export of it (`scripts/export-docs`,
BUILD §8 stage 0 step 3), never edited by hand. This file is an index with one-line gists and
citations, not a copy: read the cited entry before relying on a term. It adds the build-process
vocabulary (BUILD's, which GLOSSARY doesn't cover) and the words used in more than one sense.

## Product terms (GLOSSARY sections in brackets)

**Things to do** [GLOSSARY "Things to do"; DESIGN §5.1]

- **Activity**: reusable catalog entry for something you could do or a place you could go; `at` null for places.
- **Optional Activity**: an Activity on a trip's optional list (`trip.optional_activities`). Not "Idea" or "Bucket".
- **Scheduled Activity**: a calendar entry at a fixed time (`calendar/<year>.json`). Not "Event".
- **Event**: umbrella term, **not a collection**: anything with an `at`.
- **Task template**: reusable obligation with relative (CEL) dues only (`tasks.json`).
- **Task**: an entry in a trip's `tasks` (or brought in by `triggers`); always trip-scoped, identity `(trip, id)`; a `repeat` is bounded by the trip's dates; an optional location half makes it a location reminder (GLOSSARY "Task").
- **Task-relevant trip**, **Occurrence** / **occurrence key** (`YYYY-MM-DDTHH:MM`, never a calendar UID alone), **Prerequisite** (informal, not a type), **Stuff To Do** (the UI page), **Visit**, **Check in** (verb), **Geo-prompt**.
- **Calendar export**: an `.ics` file; one series per recurring item, written expanded when it has any skip or override (DESIGN §5.5).
- **Routine**: an exported recurring Task with no `where`; its calendar copy carries no alarm (DESIGN §5.5, `design:D63`).
- **Reminder**: in v0, a Task with a time half, a location half (an optional Task field naming a Location, an Activity or a `geo`; its name is the implementer's, residue R7-01), or both; `where` never makes a reminder location-gated; one reminder-time rule on every layer (GLOSSARY "Reminder"; DESIGN-v25 §14.1).
- **Reminder layer**: in-app, calendar alarms from an export, the content-free daily digest, or the sealed queue (DESIGN §14.1).

**Gear** [GLOSSARY "Gear"; DESIGN §3]

- **Role** (what a thing is for; the "item (category) id"), **Model** (a product filling Roles), **Unit** (one physical owned thing), **Instance** (rating-key label for duplicate copies; not Unit), **Kit**, **Loadout** (computed, never stored), **Placement**, **Bagging style**, **Capability**, **Requirement** (replaces "Need"), **One-of**, **Candidate**, **Fit**, **Hard / soft requirement**, **Shortfall**.

**Relations** [GLOSSARY "Relations"; DESIGN §3.3]

- **Relation** (a row in the relations table; owner derived from its mount root), **Relation type**, and the types **Alternatives**, **Substitutes for**, **Requires**, **Triggers**, **Pairs with**, **Consumes** (drives `restock.<B>` Tasks), **Depends on**, **Available at**; **Intrinsic vs owned relation**.

**Places and time** [GLOSSARY "Places and time", "Time"; DESIGN §5.5, §6]

- **Location**, **Plus Code**, **Seeder**, **Place picker**, **Leg** (one stay: a Location plus a date range), **Current location**, **Calendar** (the collection of Scheduled Activities), **Window**.
- **date / local-datetime / instant** (the three time types), **LocalDate / LocalDateTime** (their zoned CEL types).
- **Current zone**: the zone the device reports; drives `today`, "now", time-only reminders and every Task with no `where` (not the Current location's zone).
- Not in GLOSSARY, defined in DESIGN §5.5: the **place chain** (how a value that belongs to a place finds its zone), a **boundary day** shared by two Legs, and the **transfer Event** (the earliest Scheduled Activity that day under the arriving Leg's location).

**Trips, ratings, language** [GLOSSARY "Trips", "Ratings", "Language"]

- **Trip**, **Active trip**, **Preset** (a partial Trip deep-merged under it), **Retro**; **Rating** (0–5 in one Dimension), **Dimension** (`u`, `i`, `e`); **Language**, **Phrase**, **Phrase category**, **Active language**.

**Data and sync** [GLOSSARY "Data and sync"; DESIGN §2, §10–§13]

- **Collection**, **Manifest** (`travel.json`), **Catalog**, **Overlay**, **User**, **Bundle** (the built, validated snapshot), **Source**, **Parser**, **Transport**, **Doorbell**, **Deployment config** (`config.json`; infra defaults, never settings), **Push sender** (`trip reminders serve`; reads no data), **Backend**.
- **Op** (one edit; the only way editable data changes), **Tick**, **Fold watermark** (bundles order by a rebase generation first, then the watermark; DESIGN-v25 §10, §12.3; residue R7-11), **folded_through**, **Delivered / retired op**, **Quarantined op** (not a machine-made op on an already-set field, which is skipped and counted, DESIGN §13.3), **Outbox**, **Device ID**, **Annotation**, **Join code** (`trip1:`; never carries a PAT), **HLC**, **ULID**, **Host allowlist**.
- Not in GLOSSARY: the **PAT QR payload**, a separate versioned prefix, never mixed with the join code (DESIGN §11.4).

**Expressions, views, UI** [GLOSSARY "Expressions and views", "UI"; DESIGN §7, §15]

- **CEL**, **Condition** (`when`), **Scorer**, **View**; **Widget**, **Widget instance ID**, **Row source / row action / field renderer**, **QueryList**, **Display template**, **Plugin**, **Page context**, **Page**, **Layout**, **Tab**, **Menu**, **Token** (a themeable CSS variable), **Scheme**, **Mode**, **Density**, **Levels** / layer stack, **Qualifier**, **Profile**, **Setting**, **First-run page**, **Location Service**.

## Build and process terms (from BUILD; not in GLOSSARY)

- **L0 / L1 / L2 / L3**: the main session (one per unit; the only STATE.md writer and the only merger) / chunk supervisor / workers / helpers (BUILD §3).
- **Driver**: `scripts/next-unit`, the loop that starts headless L0s one at a time (BUILD §3.1).
- **Unit** (work unit): what one L0 session does, a stage or a batch of ≤ 4 chunks, tagged `driver` or `interactive` (BUILD §3, §3.1).
- **Chunk**: one planned work item: a GitHub issue worked on a local `chunk/<n>-<slug>` branch in its own worktree (BUILD §4.1). **M1** is the machinery chunk, **C0–C16** the v0.1 chunks (BUILD §8). `<n>` is the issue number, and `<chunk>` in a path is `<n>-<slug>` (`.ai/plan-v0.1.md` "Chunk issues").
- **Tier** (routing): 0–3, picking a chunk's pipeline; tools go up a tier (BUILD §4.2).
- **Stage**: BUILD's stages 0–9 (BUILD §2), each mapped to an ai-infra phase.
- **Seam** (the agent seam): how a testing agent drives the system, faces A–D: the `trip` CLI `--json`, the in-app test bridge `window.__trip`, `trip-drive`, the device (BUILD §5).
- **Gate**: a check with its defends-against / met / out-of-scope / cap row (BUILD §6). **Check parity**: `scripts/gates/ci-checks` is the one definition of the check set, run locally and by CI (BUILD §7.1).
- **Guiding element**: a non-Decision `.gvp/` element (goals, values, constraints, principles, heuristics, rules, user requirements). **Protected item**: a protected path (none in v0) or a guiding element (BUILD §6).
- **Approval record**: a commit at `refs/approvals/<branch>`, written only by `scripts/approve`, listing approved end states (BUILD §6, §11 item 9).
- **Residue**: a knowingly open spec question with the implementer's guess and a detection story, in `.ai/residue/<topic>.md` (BUILD §2 row 3; no `.ai/residue.md`; the files are listed in `.ai/decisions.md` "Residue").
- **Spec gate**, **severity ceiling**: the first step of a tier-2 pipeline and the cap on a lens finding's severity (BUILD §4.2; ai-infra; `.ai/routing.md` "Spec gate, lenses and severity ceilings").
- **`stop:` / `waiting:` / `lastPushed:` / `next:`**: STATE.md's machine-read driver fields; stop reasons `red-main-interactive`, `no-run`, `red-e2e`, `gate-defect`, `blocked` (BUILD §3.1; `.ai/STATE.template.md`). **`await-approval`**: the next action when only approval waits remain (BUILD §6).
- **Plain case**: the one red-`main` case recovered automatically (BUILD §3.1 "Automatic recovery").
- **Reland**: a `<branch>-r1` branch re-landing a reverted chunk (BUILD §3.1).
- **Canary**: the action `/next-unit` runs first, which the allow rules permit but the guard denies, proving the guards loaded (BUILD §3.1 step 5).
- **Sandbox**: the `travel-data-e2e` repo's main checkout and its `.claude/worktrees/`, where `spike/*` branches are pushed (BUILD §7.2, §8 stage 2).
- **`trip-main`**: the persistent emulator profile signed into the dedicated test account; **throwaway AVDs** for wipe tests (BUILD §5.4, §11 item 10).
- **Interactive pre-tag unit**: the owner sitting before a tag: one stop at v0.1 (BUILD §8 stage 6); from v0.2 the phone run is legs, each owner-present leg its own interactive unit (below; BUILD-v55 §3.1 step 2).
- **Pre-sitting check**: the driver unit before any sitting where the owner opens the app: `trip-drive walk` on the real data, the agent's E7 rehearsal against the deployed app, the UX lens on the walk output; by text, screenshots last (BUILD-v55 §5.4 "Before any owner sitting").
- **Phone run legs** (v0.2): the overnight E4 set-up → the morning E4 read → the E6 walk → `trip pull` and evidence capture → the tag; observations, not bars (BUILD-v55 §5.4, §9).
- **Push sender's deployment unit**: v0.2's early interactive unit that deploys `trip reminders serve` to the deployment's host, at a pinned travel-app sha that follows the release candidate (BUILD-v55 §9; DEPLOY-v14; residue R7-13). The **sender host** is that server; headless units don't reach it (BUILD-v55 §9).
- **Test place / test trip**: an agent-authored test Activity and Location placed by coordinates, hand-edited into the deployment's data (never `travel-app`), on a short test trip added before E4 (at the P2 preparation, so it serves both the E4 night and the E6 walk) and removed after the walk (BUILD-v55 §9; residue R7-12; plan-v0.2 D2-10, with the E4 test Task added in the P2 session, D2-39).
- **Targeted checks**: what an L2 worker runs for its change (the affected package's tests, typecheck, lint; a touched page's e2e and visual specs); the full `ci-checks` is L0's (BUILD-v55 §4.2).
- **Mutation floor tolerance**: from v0.2 the tag blocks only below `floor − 1.0`; the floor becomes max(floor, the tag's score) (BUILD-v55 §5.6; `.ai/mutation-floor.json`).

## Words used in more than one sense

Read these by context; each is listed in `.ai/prepare/s4-flags-w1.md`.

- **Unit**: an owned physical thing (GLOSSARY "Unit") vs a work unit (BUILD §3.1).
- **Tier**: routing tier 0–3 (BUILD §4.2) vs test tier (BUILD §5.6) vs candidate tiers (GLOSSARY "Candidate") vs a Setting's `tier` basic/advanced (GLOSSARY "Setting").
- **Phase**: DESIGN §21's product phases 0–4 (phase 1 = v0.1.0, VERSIONING "Milestones") vs ai-infra's phases (BUILD §2 column "ai-infra"); BUILD's own sequence is **stages**.
- **Owner**: the person the deployment serves ("the owner", BUILD §1) vs a Relation's owner, derived from its mount root (GLOSSARY "Relation").
- **Check**: not a product term ("use Tick", GLOSSARY "Check in") but BUILD's word for gates and checks (`ci-checks`, BUILD §7.1).
- **Token**: a themeable CSS variable (GLOSSARY "Token") vs a credential (a PAT, `GITHUB_TOKEN`, DESIGN §11.4; BUILD §4.5).
- **Layer**: the settings layer stack (GLOSSARY "Levels") vs reminder layers (GLOSSARY "Reminder layer") vs token layers (GLOSSARY "Token") vs subagent layers (BUILD §1, §3).
- **Bundle**: the built snapshot (GLOSSARY "Bundle") vs the fixed slot bundle in worker prompts (BUILD §3) vs a bundled file (the bundled CLI, BUILD §4.5).
- **Seam**: the agent-facing test seam (BUILD §5) vs a cheap extension point (`travel-app:P4` "Buy cheap seams now, implement on first use").
- **Mode**: light/dark/auto (GLOSSARY "Mode") vs an emulator boot mode (BUILD §8 stage 0 step 5b, D6) vs a Claude Code permission mode (BUILD §3.1 step 4).
- **Calendar**: the collection (GLOSSARY "Calendar") vs a calendar app on the phone (GLOSSARY "Calendar export").
- **Catalog**: the shared collections (GLOSSARY "Catalog") vs cairn's catalog of GVP elements (`.gvp/config.yaml`).
- **Bare GVP IDs** (`V5`, `P10`, `H10`): the owner's upstream library in DESIGN and BUILD; this project's library reuses the letters with other meanings (DESIGN Appendix D). Prefix project IDs: `travel-app:`, `design:`, `build:`.
