# The UX lens

The checklist a `reviewer-lens` works through when its lens is `ux`. Every app chunk that changes
what a user sees ends with this lens (`.claude/agents/chunk-supervisor.md`), and so does the check
before any owner sitting (BUILD §5.4, "Before any owner sitting").

## Inputs

- The walk's text: `pnpm exec trip-drive walk <data dir> [--user <~name>]` (`--json` for the
  findings as data). A chunk walks `tests/e2e/fixtures/data-realistic/`; the pre-sitting check
  walks a copy of the deployment's data view (`travel.json`, `catalog/`, `~<user>/`), never the
  data repo's root.
- `pnpm exec trip-drive inspect <route> [--data <dir>] [--user <~name>]` for each route the
  change touches: computed styles, contrast ratios, the type scale, boxes and misalignment.
- The diff and the spec, as for any lens.

Judge by text. Take no screenshots; if a question can't be answered from the walk or `inspect`,
say which question and what text would answer it (a finding against the tooling, not a guess).

## The checklist

1. **First run.** From the not-paired shell, a new user can tell what the app needs and reach
   pairing by taps alone; after pairing, a trip page, Diagnostics and every menu page are reachable
   by taps (`open:` once, at the start, as in the first-run journey).
2. **Every page reachable.** Each registered page and each record a user may need is reachable
   from the menu or a link on a page reachable by taps; the walk's `unreachable-page` and
   `unreachable-pairing` findings are blockers unless the ratchet already owns them.
3. **Labels that explain themselves.** Every control and input says what it is and, where it isn't
   obvious, where its value comes from (a token: which token, made where). No internal words in the
   UI (ids, storage keys, op or outbox jargon) where a plain word exists.
4. **Empty states.** Each empty state says what is empty and what to do about it; two adjacent
   widgets never show the same empty text (the walk's `repeated-text` and `empty-main`).
5. **Headings and structure.** Each page and each widget on a page has a heading; one `h1` per
   page, in a landmark; the order of headings follows the page.
6. **Names, not ids.** Wherever a record has a name (or `text`), the UI shows it, not its id
   (the walk's `raw-id`); a repeated row says how it differs from its neighbour.
7. **Spacing and type.** From `inspect`: sizes come from the type scale, spacing from the tokens;
   siblings line up (`inspect`'s `misaligned` list is empty); text contrast meets 4.5:1 (3:1 for
   large text); tap targets are at least 44 px tall; light and dark both hold.
8. **Paths match the words.** A button does what its label says; a fallback (paste instead of
   scan) reads as the fallback; a destructive or replacing action asks first.

## Severity

- `blocker`: a user can't get through the first-run path, or a page they need can't be reached.
- `major`: a step a new user would likely get stuck on (an unexplained field, an empty page with
  no next step, an id where the name was needed to choose).
- `minor`: it works but reads badly (jargon, a weak empty state, misalignment, a small target).
- `nit`: polish.

Findings follow `.ai/schemas/review-finding.schema.json`, with the lens `ux` and, for evidence, the
walk or `inspect` line (route and text) that shows it.
