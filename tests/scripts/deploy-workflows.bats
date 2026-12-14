#!/usr/bin/env bats
# The deploy workflows, pages.yml and self-host.yml, read as text (DESIGN 10 "One build per config",
# "version.json"; plan v0.1 C16; L0 rulings C16-R1, C16-R8). Each must:
#   - check out with `fetch-depth: 0` (so `git describe` sees the tags for version.json);
#   - run scripts/deploy/assemble-config in a step whose env maps every plan variable from
#     `vars.*` (`NAME: ${{ vars.NAME }}`);
#   - build the workspace dependencies before the app (the Pages run failed on a missing
#     @trip/core/dist/index.js): a `pnpm --filter "@trip/app^..." run build` before the app's own
#     build, or one build that covers the dependencies (`--filter "@trip/app..."`, `-r`, or the
#     root `pnpm run build`);
#   - build the app in a step that sets TRIP_CONFIG, after the assemble step;
#   - name no TRIP_DEPLOY_CONFIG (stage 0's variable, replaced by TRIP_CONFIG).
# No workflow lint runs in the repo's gates today (actionlint isn't in ci-checks), so this is a
# static check of the text only.

bats_require_minimum_version 1.5.0

VARS=(TRAVEL_APP_CONFIG SOURCE_REPO APP_NAME APP_SHORT_NAME APP_THEME_COLOR EXTRA_HOSTS RELAY_URL
    RELAY_TOPIC_ROOT PUSH_SENDER_URL VAPID_PUBLIC_KEY)

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    WF="$ROOT/.github/workflows"
}

# steps <file>: prints each step of the file's jobs as one record, records separated by a line
# holding only "---STEP---", in order. A step starts at a `- ` item directly under a `steps:` key.
steps() {
    awk '
        function indent(s) { match(s, /^ */); return RLENGTH }
        /^[[:space:]]*steps:[[:space:]]*$/ { in_steps = 1; item = -1; next }
        in_steps {
            if ($0 ~ /^[[:space:]]*$/) { if (open) print; next }
            ind = indent($0)
            if (item < 0 && $0 ~ /^[[:space:]]*- /) item = ind
            if (item >= 0 && ind < item) { if (open) print "---STEP---"; in_steps = 0; open = 0; next }
            if (ind == item && $0 ~ /^[[:space:]]*- /) { if (open) print "---STEP---"; open = 1 }
            if (open) print
        }
        END { if (open) print "---STEP---" }
    ' "$1"
}

# step_index <file> <ERE>: the 0-based index of the first step matching <ERE>, or -1.
# Regexes reach awk through ENVIRON, never -v: gawk (CI's awk) processes escape sequences in -v
# values, turning `\^` into an anchor, while mawk (a local awk) keeps them, so -v made these
# tests pass locally and fail on CI (C16's red main).
step_index() {
    steps "$1" | RE="$2" awk '
        BEGIN { n = 0; re = ENVIRON["RE"] }
        /^---STEP---$/ { if (hit) { print n; found = 1; exit } n++; next }
        $0 ~ re { hit = 1 }
        END { if (!found) print -1 }
    '
}

# step_text <file> <index>: that step's lines.
step_text() {
    steps "$1" | awk -v want="$2" 'BEGIN { n = 0 } /^---STEP---$/ { n++; next } n == want'
}

APP_BUILD_RE='pnpm[^#]*--filter[= ]+["'\'']?@trip/app["'\'']?[[:space:]]+run[[:space:]]+build([[:space:]]|$)'
DEPS_BUILD_RE='pnpm[^#]*--filter[= ]+["'\'']?@trip/app\^\.\.\.["'\'']?[[:space:]]+run[[:space:]]+build'
WHOLE_BUILD_RE='pnpm[^#]*(--filter[= ]+["'\'']?@trip/app\.\.\.["'\'']?|[[:space:]](-r|--recursive)[[:space:]].*)[[:space:]]+run[[:space:]]+build([[:space:]]|$)|pnpm[[:space:]]+(run[[:space:]]+)?(-s[[:space:]]+)?build([[:space:]]|$)'

check_checkout() {
    local f="$WF/$1" i text
    i=$(step_index "$f" 'uses:[[:space:]]*actions/checkout@')
    [ "$i" -ge 0 ]
    text=$(step_text "$f" "$i")
    echo "$text"
    grep -qE '^[[:space:]]*fetch-depth:[[:space:]]*0[[:space:]]*$' <<<"$text"
}

check_assemble() {
    local f="$WF/$1" i text v missing=()
    i=$(step_index "$f" 'scripts/deploy/assemble-config[[:space:]]+[^[:space:]]')
    echo "assemble step: $i"
    [ "$i" -ge 0 ]
    text=$(step_text "$f" "$i")
    echo "$text"
    for v in "${VARS[@]}"; do
        grep -qE "^[[:space:]]*$v:[[:space:]]*\\\$\\{\\{[[:space:]]*vars\\.$v[[:space:]]*\\}\\}[[:space:]]*$" <<<"$text" ||
            missing+=("$v")
    done
    echo "missing: ${missing[*]}"
    [ "${#missing[@]}" -eq 0 ]
}

check_build_order() {
    local f="$WF/$1" assemble app deps whole text
    assemble=$(step_index "$f" 'scripts/deploy/assemble-config')
    app=$(step_index "$f" "$APP_BUILD_RE|$WHOLE_BUILD_RE")
    echo "assemble: $assemble app: $app"
    [ "$assemble" -ge 0 ]
    [ "$app" -gt "$assemble" ]
    text=$(step_text "$f" "$app")
    echo "$text"
    grep -qE '^[[:space:]]*TRIP_CONFIG:[[:space:]]*[^[:space:]]' <<<"$text"
}

check_deps_first() {
    local f="$WF/$1" app deps whole
    whole=$(step_index "$f" "$WHOLE_BUILD_RE")
    app=$(step_index "$f" "$APP_BUILD_RE")
    deps=$(step_index "$f" "$DEPS_BUILD_RE")
    echo "whole: $whole app: $app deps: $deps"
    if [ "$whole" -ge 0 ]; then return 0; fi
    [ "$app" -ge 0 ]
    [ "$deps" -ge 0 ]
    if [ "$deps" -lt "$app" ]; then return 0; fi
    # Same step: the deps build must come first in its text.
    [ "$deps" -eq "$app" ]
    step_text "$f" "$app" | D="$DEPS_BUILD_RE" A="$APP_BUILD_RE" awk '
        BEGIN { d = ENVIRON["D"]; a = ENVIRON["A"] }
        $0 ~ d && !seen_d { seen_d = NR } $0 ~ a && !seen_a { seen_a = NR }
        END { exit !(seen_d && seen_a && seen_d < seen_a) }'
}

for wf in pages.yml self-host.yml; do
    bats_test_function --description "$wf: checks out with fetch-depth: 0" -- check_checkout "$wf"
    bats_test_function --description "$wf: runs scripts/deploy/assemble-config with every plan variable from vars.*" -- check_assemble "$wf"
    bats_test_function --description "$wf: builds the app with TRIP_CONFIG set, after assembling the config" -- check_build_order "$wf"
    bats_test_function --description "$wf: builds the workspace dependencies before the app" -- check_deps_first "$wf"
done

@test "pages.yml and self-host.yml name no TRIP_DEPLOY_CONFIG" {
    run grep -l 'TRIP_DEPLOY_CONFIG' "$WF/pages.yml" "$WF/self-host.yml"
    echo "$output"
    [ "$status" -eq 1 ]
}

@test "the step helper sees the checkout and build steps of a known shape (guards the helper)" {
    cat >"$BATS_TEST_TMPDIR/wf.yml" <<'EOF'
jobs:
  build:
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - name: Build
        env:
          TRIP_CONFIG: x
        run: |
          pnpm --filter "@trip/app^..." run build
          pnpm --filter @trip/app run build
  other:
    runs-on: x
EOF
    [ "$(step_index "$BATS_TEST_TMPDIR/wf.yml" 'actions/checkout@')" -eq 0 ]
    [ "$(step_index "$BATS_TEST_TMPDIR/wf.yml" "$APP_BUILD_RE")" -eq 1 ]
    [ "$(step_index "$BATS_TEST_TMPDIR/wf.yml" "$DEPS_BUILD_RE")" -eq 1 ]
    [ "$(step_index "$BATS_TEST_TMPDIR/wf.yml" 'runs-on')" -eq -1 ]
    step_text "$BATS_TEST_TMPDIR/wf.yml" 0 | grep -q 'fetch-depth: 0'
}

# --- pages.yml's triggers (plan v0.2 C17 deliverable 5; L0's call D2-35) ----------------------
# A merge touching only .ai/ (a mutation-floor ratchet or --lower commit) must start no Pages run,
# and the manual dispatch P7 uses must remain. Read as text (no yq on the dev machine or in CI).

# on_block <file>: the lines of the top-level `on:` mapping (up to the next top-level key).
on_block() { awk '/^on:[[:space:]]*$/ { f = 1; next } f && /^[^[:space:]#]/ { exit } f' "$1"; }

# push_block <file>: the lines under `on:` -> `push:` (up to the next key at push's indent).
push_block() {
    on_block "$1" | awk '
        function indent(s) { match(s, /^ */); return RLENGTH }
        !f && /^[[:space:]]+push:[[:space:]]*$/ { f = 1; ind = indent($0); next }
        f && /^[[:space:]]*$/ { next }
        f && indent($0) <= ind { exit }
        f'
}

@test "pages.yml: the push trigger ignores .ai/** (paths-ignore), so an .ai-only merge starts no Pages run" {
    local push
    push=$(push_block "$WF/pages.yml")
    echo "$push"
    grep -qE '^[[:space:]]+branches:.*main' <<<"$push"
    # Either `paths-ignore: ['.ai/**']` inline or a block list item under paths-ignore.
    if grep -qE "^[[:space:]]+paths-ignore:[[:space:]]*\[.*['\"]?\.ai/\*\*['\"]?.*\]" <<<"$push"; then
        return 0
    fi
    awk '/^[[:space:]]+paths-ignore:[[:space:]]*$/ { f = 1; next }
         f && /^[[:space:]]+-[[:space:]]/ { print; next }
         f { exit }' <<<"$push" | grep -qE "^[[:space:]]+-[[:space:]]+['\"]?\.ai/\*\*['\"]?[[:space:]]*$"
}

@test "pages.yml: workflow_dispatch remains a trigger" {
    on_block "$WF/pages.yml" | grep -qE '^[[:space:]]+workflow_dispatch:'
}
