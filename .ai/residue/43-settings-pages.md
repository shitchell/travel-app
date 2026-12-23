# Residue: chunk 43-settings-pages (plan item C23a, the generated settings pages)

The chunk's open choices and the review items it leaves open. The spec is
`.ai/reports/43-settings-pages-spec.md` in the main checkout (untracked). Each call is **L0's**
(Claude's reasoning, given per row); none changes a guiding element or a requirement the owner
stated. It closes C23b-05 (generated param keys are writable) and C23b-07 (the app feeds View params
into Views).

## C23a-01 · Source of the pages (spec S1)

- **Call:** the pages are generated from the param-extended registry
  (`withParamSettings(appPlugins().settings, {view, scorer})`); no `settings.schema.json` is
  written. `css-token` entries are not shown (C24's token editor).
- **Why:** C23b built the registry as the single declaration; a second file would drift from it.

## C23a-02 · Sections and placement (spec S2)

- **Call:** seven section pages in §15.9's order, Data & sync always shown, an unknown `section`
  goes to **Other**. View and scorer params go to Stuff To Do, grouped by the View's or scorer's
  name, advanced tier. A page with only advanced entries opens Advanced by default (review UX5).
- **Why:** follows DESIGN §15.9's table; "Other" keeps a plugin's setting from vanishing.

## C23a-03 · Controls and labels (spec S4)

- **Call:** control by type (switch, select, text, slider for a number with both bounds, number,
  JSON text for arrays/objects). The label is the declaration's `label` when it has one, else the
  description's first sentence, else the key; select options use `enum_labels` (review UX3, UX4).
  The slider's step comes from the declaration alone (review COR-5).
- **Why:** first-sentence labels alone gave sentence-long names (UX3); a declared label fixes that
  without changing the description.

## C23a-04 · Export and import (spec S6)

- **Call:** `trip-settings-<device>-<digits>.json` with `{kind, v, exportedAt, settings, layouts}`;
  import merges (sets the file's keys, leaves others), applies only what the layouts field registry
  can express, and reports the rest. Values are checked against the param's min/max (COR-4).
- **Why:** merge never loses a setting the file doesn't mention.

## C23a-05 · Generated param keys in the fold (spec S7, high-risk)

- **Call:** the fold accepts a user-settings field matching `view.<name>.<param>` /
  `scorer.<name>.<param>` (plain-id segments, a JSON scalar), a pattern independent of the data.
  `paramSettings` generates only entries the pattern accepts (plain ids, finite scalar defaults;
  review COR-1). An `unset` of any plain-id key in the user file is accepted
  (`STALE_SETTING_FIELD`), so stale keys can be reset (COR-2). The app checks every op with the
  fold's own `opRefusal` before it enqueues.
- **Why:** a field list built from the loaded Views would make two devices fold the same op
  differently.

## C23a-06 · Routes (spec S10)

- **Call:** a layout page plus a sub-path, `#/p/settings/<slug>` and
  `#/p/settings/search/<query>` (`settingsRoute`/`settingsSubRoute` in `host/route.ts`).
- **Why:** the settings index is already the layout page `settings`; a sub-path keeps the section
  pages inside it rather than adding host-drawn pages.

## C23a-07 · Open: the "Changed only" filter isn't kept in the route (review UX11, partly fixed)

- Wording and target size fixed; a reload drops the filter. It needs a route-state form across the
  settings pages, left for the next chunk touching them.

## C23a-08 · Open: device-level writes (spec S4)

- The pages write only the user level: no device storage exists yet.

## C23a-09 · Open: a stale key that isn't a dotted plain id (review COR-R2-1)

- The fold's unset catch-all matches only dotted plain ids, so a stale user key with another
  character (a space) can't be reset, and with the pre-enqueue check one such key makes Reset all
  refuse every key. Such a key arises only from a hand edit of `settings/user.json`. Later fix:
  Reset all skips the refused keys and names them.
