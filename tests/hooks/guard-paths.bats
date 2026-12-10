#!/usr/bin/env bats
# guard-protected.sh, guard-state.sh, guard-readonly.sh and guard-generic.sh (BUILD 7.2), fed
# synthetic PreToolUse stdin against a scratch tree of the three repos.

setup_file() {
    # The tests share one scratch tree built here, so they run in order (the file still runs
    # beside the other suites under scripts/test-bats' --jobs).
    export BATS_NO_PARALLELIZE_WITHIN_FILE=true
    load helpers
    export T="$BATS_FILE_TMPDIR"
    export TRIP_GENERICNESS_PRIVATE="$ROOT/tests/fixtures/genericness/private"
    build_tree "$T"
    # travel-app gets the genericness gate (guard-generic runs the target tree's own copy).
    local g
    for g in "$T/travel-app" "$T/travel-app/.claude/worktrees/c1"; do
        mkdir -p "$g/scripts/gates" "$g/tests/fixtures/genericness"
        cp -r "$ROOT/scripts/gates/genericness.mjs" "$ROOT/scripts/gates/genericness.d" "$g/scripts/gates/"
        echo .ai/STATE.md >>"$g/.gitignore"
    done
    mkdir -p "$T/travel-app/.claude/hooks" "$T/travel-app/scripts/gates"
    echo x >"$T/travel-app/lefthook.yml"
    # guard-protected reads each target repo's own scripts/gates/protected-paths. The live list is
    # empty for v0, so the mechanics cases run on a fixture: the machinery list (the approval
    # suites' fixture). travel-data-e2e gets it too, to show that repo stays unguarded.
    for g in "$T/travel-app" "$T/travel-app/.claude/worktrees/c1" "$T/travel-data" \
        "$T/travel-data/.claude/worktrees/c2" "$T/travel-data-e2e" "$T/travel-data-e2e/.claude/worktrees/s1"; do
        put_list "$g" "$(cat "$ROOT/tests/approval/fixtures/protected-paths")"
    done
}

setup() {
    load helpers
    APP="$T/travel-app" DATA="$T/travel-data" E2E="$T/travel-data-e2e"
    WT="$APP/.claude/worktrees/c1" DATA_WT="$DATA/.claude/worktrees/c2"
}

edit_input() { # edit_input <file> <cwd> [agent_type]
    hook_input Edit "$(jq -nc --arg f "$1" '{file_path: $f, old_string: "one", new_string: "two"}')" "$2" "${3:-}"
}
write_input() { # write_input <file> <content> <cwd> [agent_type]
    hook_input Write "$(jq -nc --arg f "$1" --arg c "$2" '{file_path: $f, content: $c}')" "$3" "${4:-}"
}

# ---------------------------------------------------------------- guard-protected

@test "protected: each protected path is denied on main in travel-app" {
    local p
    for p in lefthook.yml .claude/settings.json .claude/hooks/guard-git.sh .claude/agents/implementer.md \
        .github/workflows/ci.yml scripts/gates/ci-checks scripts/gates/genericness.d/vocabulary.txt \
        scripts/approve; do
        run_hook guard-protected.sh "$(edit_input "$APP/$p" "$APP")"
        denied protected "$p" || {
            echo "for: $p"
            return 1
        }
    done
}

@test "protected: a Write of a new file under a protected directory on main is denied" {
    run_hook guard-protected.sh "$(write_input "$APP/.claude/hooks/new/x.sh" "echo" "$APP")"
    denied protected
}

@test "protected: travel-data's protected paths are denied on main too" {
    run_hook guard-protected.sh "$(edit_input "$DATA/.github/workflows/ci.yml" "$DATA")"
    denied protected
}

@test "protected: travel-data-e2e has none" {
    run_hook guard-protected.sh "$(edit_input "$E2E/.github/workflows/e2e.yml" "$E2E")"
    allowed
}

@test "protected: an unprotected path on main is allowed" {
    run_hook guard-protected.sh "$(edit_input "$APP/a.txt" "$APP")"
    allowed
    run_hook guard-protected.sh "$(edit_input "$APP/.ai/gates-active.json" "$APP")"
    allowed
}

@test "protected: the same paths in a chunk worktree are allowed (drafts)" {
    run_hook guard-protected.sh "$(edit_input "$WT/lefthook.yml" "$APP" implementer)"
    allowed
    run_hook guard-protected.sh "$(write_input "$DATA_WT/.claude/hooks/x.sh" "echo" "$APP")"
    allowed
}

@test "protected: the branch comes from the target's own dir, not the hook's cwd" {
    # cwd in a chunk worktree, target on main: denied.
    run_hook guard-protected.sh "$(edit_input "$APP/lefthook.yml" "$WT")"
    denied protected
    # cwd on main, target in a chunk worktree: allowed.
    run_hook guard-protected.sh "$(edit_input "$WT/lefthook.yml" "$APP")"
    allowed
    # A relative target resolves against the cwd.
    run_hook guard-protected.sh "$(edit_input "lefthook.yml" "$APP")"
    denied protected
}

@test "protected: Bash writes it can see, on main, are denied" {
    local c
    for c in 'echo x > lefthook.yml' 'echo x >> .claude/settings.json' "sed -i 's/a/b/' .claude/settings.json" \
        'rm scripts/gates/ci-checks' 'chmod -x .claude/hooks/guard-git.sh' 'cp a.txt .github/workflows/x.yml' \
        'echo x | tee -a lefthook.yml' 'mv lefthook.yml lefthook.old' 'cd .claude && echo x > settings.json'; do
        run_hook guard-protected.sh "$(bash_input "$c" "$APP")"
        denied protected || {
            echo "for: $c"
            return 1
        }
    done
}

@test "protected: the same Bash writes in a chunk worktree are allowed" {
    run_hook guard-protected.sh "$(bash_input 'echo x > lefthook.yml && chmod +x .claude/hooks/a.sh' "$WT" implementer)"
    allowed
}

@test "protected: read-only Bash on protected paths is allowed" {
    run_hook guard-protected.sh "$(bash_input 'cat lefthook.yml | grep pre 2>/dev/null; ls .claude/hooks' "$APP")"
    allowed
}

@test "protected (A12): Edit/Write under the git dir's refs/approvals/ or to packed-refs is denied" {
    local p
    for p in "$APP/.git/refs/approvals/chunk/1-demo" "$APP/.git/packed-refs" "$E2E/.git/refs/approvals/x"; do
        run_hook guard-protected.sh "$(write_input "$p" "0000" "$WT")"
        denied protected "A12" || {
            echo "for: $p"
            return 1
        }
    done
}

@test "protected (A12): Bash writes under refs/approvals/ or to packed-refs are denied, even in a worktree" {
    run_hook guard-protected.sh "$(bash_input 'echo 0000 > ../../../.git/refs/approvals/chunk/1-demo' "$WT" implementer)"
    denied protected "A12"
    run_hook guard-protected.sh "$(bash_input "cp /dev/null $APP/.git/packed-refs" "$WT")"
    denied protected "A12"
    run_hook guard-protected.sh "$(bash_input "mkdir -p $APP/.git/refs/approvals/x" "$APP")"
    denied protected "A12"
}

@test "protected: a path outside any repo is allowed" {
    run_hook guard-protected.sh "$(write_input "$T/loose/lefthook.yml" "x" "$APP")"
    allowed
}

@test "protected: malformed input (an Edit without file_path) is denied" {
    run_hook guard-protected.sh "$(hook_input Edit '{}' "$APP")"
    denied protected "malformed"
    run_hook guard-protected.sh '[1, 2]'
    denied protected "malformed"
}

# ---------------------------------------------------------------- guard-protected, the v0 lists

# own_tree <list content | --none>: a fresh travel-app and travel-data, each on main with a
# worktree, whose scripts/gates/protected-paths holds <list content> (or is absent with --none).
# Sets OWN_APP and OWN_DATA.
own_tree() {
    local o=$BATS_TEST_TMPDIR/own g
    make_repo "$o/travel-app"
    make_repo "$o/travel-data"
    make_worktree "$o/travel-app" c1 chunk/1-demo
    make_worktree "$o/travel-data" c2 chunk/2-demo
    OWN_APP=$o/travel-app OWN_DATA=$o/travel-data
    for g in "$OWN_APP" "$OWN_APP/.claude/worktrees/c1" "$OWN_DATA" "$OWN_DATA/.claude/worktrees/c2"; do
        mkdir -p "$g/scripts/gates"
        if [[ $1 != --none ]]; then put_list "$g" "$1"; fi
    done
}

V0_LIST='# Protected paths (BUILD 6.1): one glob per line over repo-relative paths.
# v0: only guiding .gvp/ elements need an approval; machinery merges to main freely.
'

# machinery_allowed <repo top>: Edit, Write and a Bash write of each machinery path on main pass.
machinery_allowed() {
    local p
    for p in lefthook.yml .claude/hooks/x.sh scripts/gates/ci-checks scripts/approve; do
        run_hook guard-protected.sh "$(edit_input "$1/$p" "$1")"
        allowed || { echo "Edit of: $p"; return 1; }
        run_hook guard-protected.sh "$(write_input "$1/$p" "x" "$1")"
        allowed || { echo "Write of: $p"; return 1; }
        run_hook guard-protected.sh "$(bash_input "echo x > $p" "$1")"
        allowed || { echo "Bash write of: $p"; return 1; }
    done
}

@test "protected (v0): with a comments-only list, machinery edits on main are allowed" {
    own_tree "$V0_LIST"
    machinery_allowed "$OWN_APP"
    machinery_allowed "$OWN_DATA"
}

@test "protected (v0): with a comments-only list, a target it can't evaluate naming machinery is allowed" {
    own_tree "$V0_LIST"
    run_hook guard-protected.sh "$(bash_input 'echo x > "$PWD/lefthook.yml"' "$OWN_APP")"
    allowed
    run_hook guard-protected.sh "$(bash_input 'echo x > "$PWD/scripts/gates/ci-checks"' "$OWN_DATA")"
    allowed
}

@test "protected (v0): with no list file, machinery edits on main are allowed" {
    own_tree --none
    machinery_allowed "$OWN_APP"
    machinery_allowed "$OWN_DATA"
}

@test "protected (v0): a pattern added to the target repo's own list is denied on main" {
    own_tree "$V0_LIST"$'docs/guard/**\n'
    run_hook guard-protected.sh "$(edit_input "$OWN_APP/docs/guard/rule.md" "$OWN_APP")"
    denied protected "docs/guard/rule.md"
    run_hook guard-protected.sh "$(edit_input "$OWN_APP/lefthook.yml" "$OWN_APP")"
    allowed
    # travel-data's own (comments-only) list decides for travel-data.
    put_list "$OWN_DATA" "$V0_LIST"
    run_hook guard-protected.sh "$(edit_input "$OWN_DATA/docs/guard/rule.md" "$OWN_APP")"
    allowed
}

@test "protected (v0, A12): with a comments-only list, refs/approvals and packed-refs writes are still denied" {
    own_tree "$V0_LIST"
    local p
    for p in "$OWN_APP/.git/refs/approvals/chunk/1-demo" "$OWN_APP/.git/packed-refs" "$OWN_DATA/.git/refs/approvals/x"; do
        run_hook guard-protected.sh "$(write_input "$p" "0000" "$OWN_APP")"
        denied protected "A12" || { echo "Write of: $p"; return 1; }
        run_hook guard-protected.sh "$(edit_input "$p" "$OWN_APP")"
        denied protected "A12" || { echo "Edit of: $p"; return 1; }
    done
    run_hook guard-protected.sh "$(bash_input "echo 0000 > $OWN_APP/.git/refs/approvals/x" "$OWN_APP/.claude/worktrees/c1" implementer)"
    denied protected "A12"
    run_hook guard-protected.sh "$(bash_input "cp /dev/null $OWN_DATA/.git/packed-refs" "$OWN_DATA")"
    denied protected "A12"
}

@test "protected (v0, A12): with a comments-only list, a target it can't evaluate naming refs/approvals or packed-refs is denied" {
    own_tree "$V0_LIST"
    run_hook guard-protected.sh "$(bash_input 'echo x > "$(git rev-parse --git-dir)/refs/approvals/x"' "$OWN_APP")"
    denied protected "evaluate"
    run_hook guard-protected.sh "$(bash_input 'echo x > "$(git rev-parse --git-dir)/packed-refs"' "$OWN_APP/.claude/worktrees/c1")"
    denied protected "evaluate"
}

@test "protected (v0, A12): with no list file, refs/approvals and packed-refs writes are still denied" {
    own_tree --none
    run_hook guard-protected.sh "$(write_input "$OWN_APP/.git/refs/approvals/x" "0000" "$OWN_APP")"
    denied protected "A12"
    run_hook guard-protected.sh "$(write_input "$OWN_DATA/.git/packed-refs" "0000" "$OWN_DATA")"
    denied protected "A12"
    run_hook guard-protected.sh "$(bash_input 'echo x > "$(git rev-parse --git-dir)/refs/approvals/x"' "$OWN_APP")"
    denied protected "evaluate"
}

# ---------------------------------------------------------------- guard-state

@test "state: a subagent's Edit or Write of STATE.md is denied" {
    run_hook guard-state.sh "$(edit_input "$APP/.ai/STATE.md" "$APP" chunk-supervisor)"
    denied state "STATE.md"
    run_hook guard-state.sh "$(write_input "$APP/.ai/STATE.md" "x" "$WT" implementer)"
    denied state "STATE.md"
}

@test "state: the main session's Edit or Write of STATE.md is allowed" {
    run_hook guard-state.sh "$(edit_input "$APP/.ai/STATE.md" "$APP")"
    allowed
    run_hook guard-state.sh "$(write_input "$APP/.ai/STATE.md" "x" "$APP")"
    allowed
}

@test "state: a subagent's Bash write to STATE.md is denied, the main session's allowed" {
    run_hook guard-state.sh "$(bash_input 'echo x >> .ai/STATE.md' "$APP" implementer)"
    denied state
    run_hook guard-state.sh "$(bash_input 'echo x >> .ai/STATE.md' "$APP")"
    allowed
}

@test "state: a subagent's write to .ai/state-archive/ is denied" {
    run_hook guard-state.sh "$(write_input "$APP/.ai/state-archive/u1.md" "x" "$APP" implementer)"
    denied state
}

@test "state: a subagent may write other files, and read STATE.md" {
    run_hook guard-state.sh "$(write_input "$APP/.ai/reports/c1.json" "{}" "$APP" chunk-supervisor)"
    allowed
    run_hook guard-state.sh "$(bash_input 'cat .ai/STATE.md' "$APP" implementer)"
    allowed
}

@test "state: malformed input is denied" {
    run_hook guard-state.sh 'nope'
    denied state "malformed"
    run_hook guard-state.sh "$(jq -nc '{tool_name: "Write", tool_input: {file_path: "x"}, agent_id: 3}')"
    denied state "malformed"
}

# ---------------------------------------------------------------- guard-readonly

@test "readonly: a reviewer-lens Edit or Write is denied" {
    run_hook guard-readonly.sh "$(edit_input "$WT/a.txt" "$WT" reviewer-lens)"
    denied readonly "reviewer-lens"
    run_hook guard-readonly.sh "$(write_input "$T/scratch.txt" "x" "$WT" reviewer-lens)"
    denied readonly "reviewer-lens"
}

@test "readonly: mutating Bash from a reviewer-lens is denied" {
    local c
    for c in 'echo x > notes.md' 'rm a.txt' 'touch x' "sed -i 's/a/b/' a.txt" 'git add -- a.txt' \
        'git commit -F m' 'git stash' 'gh issue comment 3 --body x' 'pnpm install' 'pnpm add left-pad' \
        'pnpm exec prettier --write .' 'pnpm exec eslint --fix .' "sh -c 'echo x > y'" 'git -C . branch new'; do
        run_hook guard-readonly.sh "$(bash_input "$c" "$WT" reviewer-lens)"
        denied readonly || {
            echo "for: $c"
            return 1
        }
    done
}

@test "readonly: read-only Bash from a reviewer-lens is allowed" {
    local c
    for c in 'git diff main...HEAD' 'git log --oneline | head -5' 'cat a.txt | grep one 2>/dev/null' \
        'pnpm test' 'pnpm exec prettier --check .' 'ls -la && wc -l a.txt' 'gh issue view 3'; do
        run_hook guard-readonly.sh "$(bash_input "$c" "$WT" reviewer-lens)"
        allowed || {
            echo "for: $c"
            return 1
        }
    done
}

@test "readonly: other agent types and the main session aren't affected" {
    run_hook guard-readonly.sh "$(edit_input "$WT/a.txt" "$WT" implementer)"
    allowed
    run_hook guard-readonly.sh "$(bash_input 'echo x > notes.md' "$WT")"
    allowed
}

@test "readonly: malformed input is denied" {
    run_hook guard-readonly.sh "$(hook_input Bash '{"command": null}' "$WT" reviewer-lens)"
    denied readonly "malformed"
}

# ---------------------------------------------------------------- guard-generic

# The planted owner identifiers live only in the exempt fixtures; read one at run time.
planted() { cat "$ROOT/tests/fixtures/genericness/planted/$1"; }

@test "generic: a Write adding an owner identifier to travel-app is denied, naming the token" {
    local token
    token=$(planted owner-host.expect)
    run_hook guard-generic.sh "$(write_input "$WT/notes.md" "$(planted owner-host.txt)" "$WT" implementer)"
    denied generic "$token"
}

@test "generic: an absolute home path is denied" {
    run_hook guard-generic.sh "$(write_input "$APP/run.sh" "$(planted home-path.sh)" "$APP")"
    denied generic "home path"
}

@test "generic: an Edit whose new text adds an identifier is denied" {
    echo 'The trip plan lists one stop.' >"$WT/plan.md"
    local token
    token=$(planted owner-email.expect)
    run_hook guard-generic.sh "$(hook_input Edit "$(jq -nc --arg f "$WT/plan.md" --arg n "$token" \
        '{file_path: $f, old_string: "one", new_string: $n}')" "$WT" implementer)"
    denied generic "$token"
}

@test "generic: generic text is allowed" {
    run_hook guard-generic.sh "$(write_input "$WT/notes.md" 'The trip plan lists every stop.' "$WT")"
    allowed
    # Its own file: the Edit must apply (old_string present) for the result to be scanned.
    echo 'The trip plan lists one stop.' >"$WT/plan-generic.md"
    run_hook guard-generic.sh "$(hook_input Edit "$(jq -nc --arg f "$WT/plan-generic.md" \
        '{file_path: $f, old_string: "one", new_string: "every", replace_all: true}')" "$WT")"
    allowed
}

@test "generic: tests/fixtures/genericness/** is exempt" {
    run_hook guard-generic.sh "$(write_input "$WT/tests/fixtures/genericness/planted/x.txt" "$(planted owner-host.txt)" "$WT")"
    allowed
}

@test "generic: travel-data, gitignored files and paths outside a repo aren't checked" {
    run_hook guard-generic.sh "$(write_input "$DATA_WT/notes.md" "$(planted owner-host.txt)" "$WT")"
    allowed
    run_hook guard-generic.sh "$(write_input "$APP/.ai/STATE.md" "$(planted owner-host.txt)" "$APP")"
    allowed
    run_hook guard-generic.sh "$(write_input "$T/loose/notes.md" "$(planted owner-host.txt)" "$APP")"
    allowed
}

@test "generic: an unfamiliar generic word is allowed (build:D20)" {
    # A word in no list at all: once a denial, now fine, since only the owner's words fail.
    local word
    word=$(printf '%s' trip stop plan)
    run_hook guard-generic.sh "$(write_input "$WT/notes.md" "The $word runs." "$WT")"
    allowed
}

@test "generic: an Edit adding a host to identifiers.txt is judged by the list it leaves" {
    # The new host is built at run time, so this file itself stays generic.
    local ids=$WT/scripts/gates/genericness.d/identifiers.txt host anchor
    host="$(printf '%s' trip stop plan).org"
    anchor=$(grep -v '^#' "$ids" | grep -m1 .)
    # Not yet listed: prose naming it is denied.
    run_hook guard-generic.sh "$(write_input "$WT/notes.md" "See $host for it." "$WT")"
    denied generic "$host"
    # Adding it to the list itself, as the denial says to, is allowed.
    run_hook guard-generic.sh "$(hook_input Edit "$(jq -nc --arg f "$ids" --arg o "$anchor" --arg n "$anchor
$host" '{file_path: $f, old_string: $o, new_string: $n}')" "$WT")"
    allowed
    # The check ran on a scratch copy: the tree's list is unchanged.
    ! grep -qxF "$host" "$ids"
}

@test "generic: identifiers already in the file don't block an unrelated edit" {
    planted owner-host.txt >"$WT/old.md"
    echo 'one more line' >>"$WT/old.md"
    run_hook guard-generic.sh "$(hook_input Edit "$(jq -nc --arg f "$WT/old.md" \
        '{file_path: $f, old_string: "one more", new_string: "every"}')" "$WT")"
    allowed
}

@test "generic: malformed input (a Write without content) is denied" {
    run_hook guard-generic.sh "$(hook_input Write "$(jq -nc --arg f "$WT/x.md" '{file_path: $f}')" "$WT")"
    denied generic "malformed"
}

# ---------------------------------------------------------------- targets the guard can't evaluate

@test "protected: a write target it can't evaluate that names a protected path is denied" {
    run_hook guard-protected.sh "$(bash_input 'echo x > "$PWD/lefthook.yml"' "$APP")"
    denied protected "evaluate"
    run_hook guard-protected.sh "$(bash_input 'echo x > "$(git rev-parse --git-dir)/refs/approvals/x"' "$WT")"
    denied protected "evaluate"
    run_hook guard-protected.sh "$(bash_input 'echo x > "$PWD/notes.md"' "$APP")"
    allowed
}

@test "state: a subagent's write target it can't evaluate that names STATE.md is denied" {
    run_hook guard-state.sh "$(bash_input 'echo x > "$PWD/.ai/STATE.md"' "$APP" implementer)"
    denied state
}

@test "readonly: xargs into a writer, npm ci and diff --output from a reviewer-lens are denied" {
    local c
    for c in 'xargs rm < list' 'npm ci' 'git diff --output=x.patch' 'git log --output x.log'; do
        run_hook guard-readonly.sh "$(bash_input "$c" "$WT" reviewer-lens)"
        denied readonly || {
            echo "for: $c"
            return 1
        }
    done
}
