# Residue: chunk 50-data-use-page (plan item C29, the "how we use your data" page)

The chunk's open choices and guesses. Each call is L0's spec call or the lens's finding left open
(Claude's reasoning, given per row); none changes a guiding element or a requirement the owner
stated. The full spec is `.ai/reports/50-data-use-page-spec.md` (gitignored).

## C29-01 · The page reads the list the build emits

- **Call:** the build emits the outside-sends list it checked as `outside-sends.json` (precached);
  the page fetches it. A failed or malformed load is an error, never an empty list.
- **Why:** generated, not hand-written (DESIGN §10.2); an import of `defaults/outside-sends.json`
  would ignore `TRIP_OUTSIDE_SENDS` and could differ from what the CSP check saw.
- **Cost if wrong:** the loader and one emitted file.

## C29-02 · Grouping by the runtime allowlist

- **Call:** "Not used by this version" holds the five phase-3 ids (a constant, D2-26) whatever the
  config says; "Used by this app" is an entry whose `hosts` is `[]` or names a key the runtime
  allowlist has; the rest is "Not set up on this deployment". Every entry appears once.
- **Why:** no new field in the list (the plan keeps C29 at tier 1); the allowlist is already what
  the app can reach.
- **Cost if wrong:** one pure function.

## C29-03 · The page is in the rendered menu

- **Call:** not in the layout's `menu` array, but the rendered menu lists it before Diagnostics,
  since DESIGN §15.3 says the menu always lists every page. The spec's first draft said "not in
  the menu"; the implementer found the conflict and L0 followed DESIGN. Every baseline that shows
  the menu was regenerated (75 checkpoints).
- **Cost if wrong:** a layout edit and a baseline regeneration.

## C29-04 · The list's wording is internal (UX lens UX4, open)

- **Finding:** the page shows the list's `party`/`when`/`reads` text as written, which uses
  internal words ("ops", "app-shell fetch", "extraHosts") and says "the user" where the page says
  "you".
- **Why open:** editing `defaults/outside-sends.json` is the outside-sends list, which makes a
  chunk tier 2 high-risk; out of C29's scope.
- **Next:** a plain-language pass over the list's strings, kept in sync with DESIGN §10.2's table.

## C29-05 · The push service shows as used with no push sender (UX lens UX5, open)

- **Finding:** with no `push.senderUrl` configured, "Push service" (hosts `[]`) is under "Used by
  this app" while "Push sender" is under "Not set up", so the page overstates who sees data.
- **Why open:** fixing it generically needs the list to say which config key a `hosts: []` party
  depends on (a new field, tier 2 high-risk); keying it to the id would be a hand-written rule.
- **Next:** with C29-04, consider a `dependsOn` key on such entries.

## C29-06 · The error state's wording is the host's (UX lens UX6, not taken)

- **Finding:** a failed load reads "This widget failed: data-use · The list of who can see your
  data couldn't be loaded.", with an internal id and no next step.
- **Why not taken:** the widget host renders every widget's error state the same way (DESIGN
  §15.1, "The host renders loading, empty and error states"); a better wording is a host-wide
  change for every widget, not this page's.
