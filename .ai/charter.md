# Charter: what travel-app is for

**This file is a pointer.** This project uses a cairn GVP library, so the charter _is_
`.gvp/library/project.yaml` (meta name `travel-app`); this file only orients and points
(ai-infra `reference/bootstrap.md` §"charter.md / decisions/": "Where `cairn` is in use, this is
the `.gvp/` library and `charter.md` is a pointer to it"). The library is the authority on every
decision the design describes; where DESIGN and the library disagree, the library wins (DESIGN
header, v21). The full order: BUILD, then the library on decisions, then GLOSSARY on wording, then
DESIGN (`CLAUDE.md`; DESIGN header; GLOSSARY header). How to query it: `.ai/decisions.md`.

Every line below is an element's ID and its `name` field as written in `project.yaml`, not a
restatement; a parenthesis after a name is this file's note on the element's status, not part of
the name. Read the element itself (`cairn inspect travel-app:<id> --hops 1`) before relying
on it; the name is a label, the `statement` is the content.

## In one paragraph

A single, generic, offline-first trip tool: a static web app (PWA) for phone and desktop, reading
a private data repository through pluggable sources, with every edit an op that CI folds into a
validated bundle (DESIGN §1 Goals TG1–TG16; §10; §13). The app repository is public and generic;
everything deployment-specific lives in the deployment's private data repo (DESIGN header,
"Repos"; `travel-app:R2`). v0 is the alpha line with no compatibility promised between v0
versions (VERSIONING "The rule"; `travel-app:U11`).

## Goals (active; `project.yaml` `goals`)

- `G1` One tool for every trip
- `G2` DRY, extensible, validated data
- `G7` Pluggable sources, private data
- `G9` Two-way sync that grows into full editing
- `G11` Relevance-first, polished, highly customizable UI
- `G12` Usable without an AI assistant, and by other people
- `G13` The data host needs no trust (a stated limit until then)
- `G14` Any work can be tried in a test environment, always (deferred: `build:D8`, BUILD §6)
- `G15` Location reminders and notifications work in real time (closed-app half a stated limit)

`G3`–`G6`, `G8`, `G10` are retired tombstones, reclassified as user requirements `U1`–`U6`.

## Exclusions

- `X5` No calendar-provider specifics (`X1`–`X4` retired: reclassified as `design:D203`–`D205`
  and `U11`).

## Values (active; `project.yaml` `values`)

- `V1` Simplicity
- `V2` Transparency
- `V3` Composability and DRY
- `V4` User autonomy
- `V5` Data preservation
- `V7` Flexibility and optionality
- `V8` Genericness
- `V9` Clarity and resilience to extension
- `V10` Easy for anyone to use
- `V11` Privacy and minimal trust

`V6` and `V12` are retired (reclassified as `P45` and `C24`).

## The owner's stated requirements (`project.yaml` `user_requirements`)

These are what the owner asked for; a change that affects one goes to the owner (BUILD §3 "Human
in the loop", (b); `travel-app:U15`, `travel-app:H23`).

- `U1` Fully expressive conditions, or none
- `U2` Presets can define anything a trip can
- `U3` A static web app on any static host
- `U4` Offline, always
- `U5` Updates reach the phone without re-sending files
- `U6` Importance and usage ratings per item category, model and trip
- `U7` Every question to the owner becomes a setting
- `U8` Tasks are trip-scoped, and recurrence never outlives the trip
- `U9` The app-level location setting is authoritative
- `U10` Nothing changes the owner's servers without their OK
- `U11` No backwards compatibility within v0
- `U12` A reminder can carry a time, a location, or both
- `U13` The backwards-compatibility mechanism is proven before compatibility matters
- `U14` Two items of the same model are rated separately
- `U15` The owner's input is guiding-element review and his own requirements
- `U16` In v0, merging to main needs no owner approval
- `U17` An in-app page says who can access which data

## Everything else in the library

`project.yaml` also holds constraints (`C1`–`C24`), principles (`P1`–`P51`), rules (`R1`–`R27`)
and heuristics (`H1`–`H23`), several retired as tombstones. List them with
`cairn query --category <constraint|principle|rule|heuristic> -d travel-app`. Decisions live in
`design.yaml` and `build.yaml` (see `.ai/decisions.md`).

The elements BUILD itself cites for how the project is run: `travel-app:U15`, `travel-app:U16`,
`travel-app:H23`, `travel-app:G14`, `build:D7`, `build:D8` (BUILD §1, §3, §6, §11 items 12–13).

## Which ID is which

Bare IDs in DESIGN and BUILD (`V5`, `P10`, `H10`, `CP14`, `P15`, `P18`, …) cite the owner's
**upstream** library, not this one; this project's library reuses the same letters with other
meanings (DESIGN header "Marking"; DESIGN Appendix D). Always read a project element by its
prefixed ID (`travel-app:`, `design:`, `build:`).

## Open in the library

Stage 1 ended "coherent with residue": `.ai/residue/gvp-stage1.md` (BUILD §8 stage 1, "As run").
