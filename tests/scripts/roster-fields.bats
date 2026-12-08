#!/usr/bin/env bats
# scripts/gates/roster-fields: the mechanical four-field walk over the gate roster (H6: a rule
# requiring N fields needs a check that all N are present). Each case writes a small roster file
# in a scratch repo and runs the real gate on it.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    GATE="$ROOT/scripts/gates/roster-fields"
    REPO="$BATS_TEST_TMPDIR/repo"
    mkdir -p "$REPO/.ai"
    git -C "$REPO" init -q
    cd "$REPO"
}

HEADER='| Gate | Defends against | Met when | Out of scope | Cap | Legal move |
|---|---|---|---|---|---|'

# good_row <first cell>: a row with all five fields filled.
good_row() { echo "| $1 | style drift | eslint exits 0 | formatting | one run | fix the code |"; }

@test "a minimal roster with every field filled passes and reports what it checked" {
    printf '# Roster\n\n%s\n%s\n' "$HEADER" "$(good_row lint)" >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "roster-fields: 1 row(s) in 1 table(s); 0 finding(s)" ]
}

@test "with no argument it reads .ai/gates.md" {
    printf '%s\n%s\n%s\n' "$HEADER" "$(good_row lint)" "$(good_row secrets)" >.ai/gates.md
    run "$GATE"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "roster-fields: 2 row(s) in 1 table(s); 0 finding(s)" ]
}

@test "rows and tables are counted across every roster table in the file" {
    printf '%s\n%s\n\nprose between\n\n%s\n%s\n%s\n' "$HEADER" "$(good_row lint)" \
        "$HEADER" "$(good_row secrets)" "$(good_row build)" >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "roster-fields: 3 row(s) in 2 table(s); 0 finding(s)" ]
}

@test "header cells match case-insensitively after trimming and dropping * _ and backticks" {
    printf '%s\n%s\n%s\n' \
        '| Gate |  **Defends against** | _met when_ | `Out of Scope` | CAP | legal move |' \
        '|---|---|---|---|---|---|' "$(good_row lint)" >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "roster-fields: 1 row(s) in 1 table(s); 0 finding(s)" ]
}

@test "a blank cell is a finding naming the file, line, row and column" {
    printf '%s\n%s\n' "$HEADER" '| lint | style drift | eslint exits 0 | formatting |   | fix the code |' >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"gates.md:3: lint: 'Cap' is empty"* ]]
    [ "${lines[${#lines[@]} - 1]}" = "roster-fields: 1 row(s) in 1 table(s); 1 finding(s)" ]
}

@test "placeholder cells (- — TBD TODO ?) count as empty" {
    printf '%s\n%s\n%s\n%s\n%s\n%s\n' "$HEADER" \
        '| a | - | m | o | c | l |' \
        '| b | d | — | o | c | l |' \
        '| c | d | m | TBD | c | l |' \
        '| d | d | m | o | TODO | l |' \
        '| e | d | m | o | c | ? |' >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"gates.md:3: a: 'Defends against' is empty"* ]]
    [[ $output == *"gates.md:4: b: 'Met when' is empty"* ]]
    [[ $output == *"gates.md:5: c: 'Out of scope' is empty"* ]]
    [[ $output == *"gates.md:6: d: 'Cap' is empty"* ]]
    [[ $output == *"gates.md:7: e: 'Legal move' is empty"* ]]
    [ "${lines[${#lines[@]} - 1]}" = "roster-fields: 5 row(s) in 1 table(s); 5 finding(s)" ]
}

@test "placeholders in emphasis or code marks, lower case, with a dot, an en dash or n/a count as empty" {
    printf '%s\n%s\n%s\n%s\n%s\n%s\n' "$HEADER" \
        '| a | **TBD** | m | o | c | l |' \
        '| b | d | _—_ | o | c | l |' \
        '| c | d | m | `tbd` | c | l |' \
        '| d | d | m | o | TODO. | l |' \
        '| e | d | m | o | c | – |' >gates.md
    printf '%s\n' '| f | d | m | o | c | n/a |' >>gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    [ "${lines[${#lines[@]} - 1]}" = "roster-fields: 6 row(s) in 1 table(s); 6 finding(s)" ]
}

@test "a cell that says FLAG is a finding" {
    printf '%s\n%s\n' "$HEADER" '| lint | style drift | eslint exits 0 | FLAG: restate | one run | fix the code |' >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"gates.md:3: lint: 'Out of scope' says FLAG"* ]]
}

@test "FLAG on a line outside any table is a finding" {
    printf '%s\n%s\n\nFLAG: the cap is still open.\n' "$HEADER" "$(good_row lint)" >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"gates.md:5: still says FLAG"* ]]
}

@test "FLAG only matches as a whole, case-sensitive word" {
    printf '%s\n%s\n\nFeature flags and FLAGS are not the marker; neither is flag.\n' \
        "$HEADER" "$(good_row lint)" >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 0 ]
    [ "${lines[${#lines[@]} - 1]}" = "roster-fields: 1 row(s) in 1 table(s); 0 finding(s)" ]
}

@test "'not restated in v51' anywhere is a finding" {
    printf '%s\n%s\n\nThe cap is not restated in v51 yet.\n' "$HEADER" "$(good_row lint)" >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"gates.md:5: still marks a field as not restated"* ]]
}

@test "a roster table missing one of the five columns is a finding" {
    printf '%s\n%s\n%s\n' '| Gate | Defends against | Met when | Out of scope | Cap |' \
        '|---|---|---|---|---|' '| lint | d | m | o | c |' >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"gates.md:1: table lacks column 'Legal move'"* ]]
}

@test "a file with no roster table is a finding: nothing was checked" {
    printf '# Notes\n\n| a | b |\n|---|---|\n| 1 | 2 |\n' >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"no roster rows found: nothing was checked"* ]]
}

@test "a roster table with a header and no data rows is a finding: nothing was checked" {
    printf '%s\n\nprose\n' "$HEADER" >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"no roster rows found: nothing was checked"* ]]
}

@test "a pipe inside backticks is not a cell separator" {
    # Split wrongly, the empty Cap cell would shift and be reported as another column.
    printf '%s\n%s\n' "$HEADER" '| `x|y` gate | d | m | o |  | l |' >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"gates.md:3: \`x|y\` gate: 'Cap' is empty"* ]]
    [ "${lines[${#lines[@]} - 1]}" = "roster-fields: 1 row(s) in 1 table(s); 1 finding(s)" ]
}

@test "an escaped pipe is not a cell separator" {
    printf '%s\n%s\n' "$HEADER" '| a\|b | d | m | o |  | l |' >gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 1 ]
    grep -qE "^gates\.md:3: a\\\\?\|b: 'Cap' is empty$" <<<"$output"
    [ "${lines[${#lines[@]} - 1]}" = "roster-fields: 1 row(s) in 1 table(s); 1 finding(s)" ]
}

@test "a missing file exits 2" {
    run "$GATE" no-such-file.md
    echo "$output"
    [ "$status" -eq 2 ]
}

@test "an unreadable file exits 2" {
    printf '%s\n%s\n' "$HEADER" "$(good_row lint)" >gates.md
    chmod 000 gates.md
    run "$GATE" gates.md
    echo "$output"
    [ "$status" -eq 2 ]
}
