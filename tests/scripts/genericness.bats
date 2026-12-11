#!/usr/bin/env bats
# scripts/gates/genericness (BUILD 6; build:D20): an identifier allowlist and an owner-word denylist.
# The owner-specific strings live only in tests/fixtures/genericness/, which the gate exempts;
# each planted/<case>.<ext> has a planted/<case>.expect naming the one token it must be caught on.

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    GATE="$ROOT/scripts/gates/genericness"
    FIX="$ROOT/tests/fixtures/genericness"
    export TRIP_GENERICNESS_PRIVATE="$FIX/private"
}

# A scratch repo holding a copy of the gate, so staged and whole-tree runs can be planted.
scratch_repo() {
    REPO="$BATS_TEST_TMPDIR/repo"
    mkdir -p "$REPO/scripts/gates"
    cp -r "$ROOT/scripts/gates/genericness" "$ROOT/scripts/gates/genericness.mjs" \
        "$ROOT/scripts/gates/genericness.d" "$REPO/scripts/gates/"
    git -C "$REPO" init -q
    printf 'The trip plan lists every stop.\n' >"$REPO/notes.md"
    cd "$REPO"
}

@test "each planted owner identifier fails, caught on exactly its planted token" {
    local n=0
    for expect in "$FIX"/planted/*.expect; do
        token=$(<"$expect")
        file=$(ls "${expect%.expect}".* | grep -v '\.expect$')
        run "$GATE" --no-exempt "$file"
        echo "$file (expect \"$token\") -> $status"
        echo "$output"
        [ "$status" -eq 1 ]
        findings=$(grep -c ': "' <<<"$output")
        [ "$findings" -ge 1 ]
        [ "$(grep ': "' <<<"$output" | grep -cF "\"$token")" -eq "$findings" ]
        n=$((n + 1))
    done
    [ "$n" -ge 10 ]
}

@test "generic text with allowlisted hosts, words and ~demo passes" {
    run "$GATE" --no-exempt "$FIX/ok/clean.md"
    echo "$output"
    [ "$status" -eq 0 ]
}

@test "tests/fixtures/genericness/** is exempt by default" {
    run "$GATE" "$FIX"/planted/*
    [ "$status" -eq 0 ]
}

@test "a planted file in a tracked tree fails the whole-tree run" {
    scratch_repo
    run "$GATE"
    echo "$output"
    [ "$status" -eq 0 ]
    cp "$FIX/planted/owner-handle.txt" readme.txt
    run "$GATE"
    [ "$status" -eq 1 ]
    [[ $output == *"readme.txt:1: owner-specific word: \"$(<"$FIX/planted/owner-handle.expect")\""* ]]
}

@test "the same file under tests/fixtures/genericness/ passes the whole-tree run" {
    scratch_repo
    mkdir -p tests/fixtures/genericness
    cp "$FIX/planted/owner-handle.txt" tests/fixtures/genericness/
    run "$GATE"
    [ "$status" -eq 0 ]
}

@test "--staged checks the index content, not the working tree" {
    scratch_repo
    cp "$FIX/staged.md" staged.md
    git add staged.md
    printf 'Ask the owner.\n' >staged.md
    run "$GATE" --staged
    [ "$status" -eq 1 ]
    [[ $output == *"staged.md:1: owner-specific word: \"$(<"$FIX/planted/owner-name.expect")\""* ]]
    run "$GATE"
    [ "$status" -eq 0 ]
}

@test "UUIDs (cairn provenance ids) are skipped, but an owner word beside one is still caught" {
    scratch_repo
    printf 'id: 0%s-9f2e-4c1a-bd7e-a1c3e5f7b9d2\n' "$(printf '%s' ec f adb3)" >ids.yaml
    run "$GATE" ids.yaml
    echo "$output"
    [ "$status" -eq 0 ]
    printf 'id: 0%s-9f2e-4c1a-bd7e-a1c3e5f7b9d2 by %s\n' "$(printf '%s' ec f adb3)" "$(<"$FIX/planted/owner-name.expect")" >ids.yaml
    run "$GATE" ids.yaml
    echo "$output"
    [ "$status" -eq 1 ]
}

# ---- build:D20: words fail only when they are the owner's. The synthetic owner words come from
# the exempt fixtures at run time, so this file's own text stays generic.

d20_words() {
    OWN=$(<"$FIX/planted/owner-name.expect")
    HOST=$(<"$FIX/planted/owner-host.expect")
    TOWN=$(sed -n 's/^\([A-Za-z]*\),.*/\1/p' "$FIX/private/export-docs.scrub")
    LOCAL_GATE="$REPO/scripts/gates/genericness"
    DENY="$REPO/scripts/gates/genericness.d/deny.sha256"
}

@test "unfamiliar generic words, hex constants and camelCase identifiers pass" {
    scratch_repo
    # Every one of these was a denial under the old total word allowlist.
    printf 'const crc = zlibDeflate(0xEDB88320); // a nullable etag, rollover, requestfinished\n' >code.ts
    run "$GATE" code.ts
    echo "$output"
    [ "$status" -eq 0 ]
}

@test "an owner word fails whole, inside camelCase, and with a suffix" {
    scratch_repo
    d20_words
    printf 'ask%s()\nThe %ss ran.\n' "${OWN^}" "$HOST" >a.ts
    run "$GATE" a.ts
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"a.ts:1: owner-specific word: \"$OWN\""* ]]
    [[ $output == *"a.ts:2: owner-specific word: \"${HOST}s\""* ]]
}

@test "the scrub list's left side counts, its replacement side and known words don't" {
    scratch_repo
    d20_words
    printf '%s is in the province.\n' "$TOWN" >a.md
    run "$GATE" a.md
    [ "$status" -eq 1 ]
    [[ $output == *"owner-specific word: \"${TOWN,,}\""* ]]
    # "home town" is the replacement side; "province" is a known word; and a known word that
    # starts with a short listed stem plus a suffix ("surly") is still just a known word.
    printf 'The home town is in the province; a surly reply.\n' >a.md
    run "$GATE" a.md
    echo "$output"
    [ "$status" -eq 0 ]
}

@test "with no private lists, the committed hashes still catch the words (as in CI)" {
    scratch_repo
    d20_words
    export TRIP_GENERICNESS_PRIVATE="$BATS_TEST_TMPDIR/none"
    printf 'Ask %s.\n' "$OWN" >a.md
    run "$LOCAL_GATE" a.md
    [ "$status" -eq 0 ] # not in the committed hashes yet
    printf '%s\n' "$(printf '%s' "$OWN" | sha256sum | cut -d' ' -f1)" >>"$DENY"
    run "$LOCAL_GATE" a.md
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *"owner-specific word: \"$OWN\""* ]]
}

@test "--sync-deny writes hashes only, never the words, and clears the behind note" {
    scratch_repo
    d20_words
    run "$LOCAL_GATE" notes.md
    [[ $output == *"genericness: note: the private lists hold"* ]]
    run "$LOCAL_GATE" --sync-deny
    echo "$output"
    [ "$status" -eq 0 ]
    grep -q "$(printf '%s' "$OWN" | sha256sum | cut -d' ' -f1)" "$DENY"
    ! grep -qi -e "$OWN" -e "$HOST" -e "$TOWN" "$DENY"
    run "$LOCAL_GATE" notes.md
    [[ $output != *"note:"* ]]
    [ "$status" -eq 0 ]
}

@test "--sync-deny refuses without private lists" {
    scratch_repo
    d20_words
    run "$LOCAL_GATE" --sync-deny --private "$BATS_TEST_TMPDIR/none"
    [ "$status" -eq 2 ]
    [[ $output == *"no private lists"* ]]
}

@test "file paths are checked too" {
    scratch_repo
    name=$(<"$FIX/dir-name/name")
    mkdir -p "$name"
    printf 'plan\n' >"$name/notes.md"
    run "$GATE"
    [ "$status" -eq 1 ]
    [[ $output == *"$name/notes.md (path): owner-specific word: \"$name\""* ]]
}

@test "a symlink to an absolute home path fails" {
    scratch_repo
    ln -s "$(<"$FIX/symlink-target")" link
    run "$GATE"
    [ "$status" -eq 1 ]
    [[ $output == *'link:1: absolute home path'* ]]
}

@test "the repository's own tracked text passes" {
    cd "$ROOT"
    run "$GATE"
    echo "$output" | tail -20
    [ "$status" -eq 0 ]
}

@test "an exact-URL entry in identifiers.txt allows that URL only, never its host (C16 SEC-2)" {
    # The URLs are spelled with the scheme apart, so this file itself names none of them.
    ids="$ROOT/scripts/gates/genericness.d/identifiers.txt"
    grep -qx "https:$(printf '//%s' bit.ly/wb-precache)" "$ids"
    ! grep -qx 'bit[.]ly' "$ids"
    printf 'const w = "%s//bit.ly/wb-precache";\n' https: >"$BATS_TEST_TMPDIR/listed.js"
    run "$GATE" --no-exempt "$BATS_TEST_TMPDIR/listed.js"
    echo "$output"
    [ "$status" -eq 0 ]
    printf 'const w = "%s//bit.ly/another-link";\n' https: >"$BATS_TEST_TMPDIR/other.js"
    run "$GATE" --no-exempt "$BATS_TEST_TMPDIR/other.js"
    echo "$output"
    [ "$status" -eq 1 ]
    [[ $output == *'host not in identifiers.txt: "bit.ly"'* ]]
    printf 'const w = "%s//bit.ly/wb-precache/more";\n' https: >"$BATS_TEST_TMPDIR/longer.js"
    run "$GATE" --no-exempt "$BATS_TEST_TMPDIR/longer.js"
    [ "$status" -eq 1 ]
}
