#!/usr/bin/env bats
# guard-git.sh: the git/gh allowlist (BUILD 7.2). One bite test per denied form and per
# main-session-only form (run as main, allowed, and as a subagent with agent_id, denied),
# every allowed shape, the worktree, sandbox, gist, gh and refs/approvals cases, and the canary.

setup_file() {
    # The tests share one scratch tree built here, so they run in order (the file still runs
    # beside the other suites under scripts/test-bats' --jobs).
    export BATS_NO_PARALLELIZE_WITHIN_FILE=true
    load helpers
    export T="$BATS_FILE_TMPDIR"
    build_tree "$T"
    local app="$T/travel-app"
    scratch_git "$app" branch chunk/3-merged
    scratch_git "$app" branch chunk/4-open
    scratch_git "$app" tag v0.0.1
    git -C "$app" config trip.ownerLabel needs-owner
    mkdir -p "$app/.ai/spikes/public" "$app/.ai/spikes/private" "$app/sub"
    echo note >"$app/.ai/spikes/public/note.md"
    echo secret >"$app/.ai/spikes/private/note.md"
    git -C "$app" -c core.hooksPath=/dev/null switch -q chunk/4-open
    echo two >"$app/b.txt"
    scratch_git "$app" add -A
    scratch_git "$app" commit -q -m 'feat: open work' --no-verify
    git -C "$app" switch -q main
    git -C "$app" remote add data "$T/travel-data"
    mkdir -p "$app/.claude/worktrees/c1/schema"
    echo '{}' >"$app/.claude/worktrees/c1/schema/s.json"

    # A head merge on main (the plain red-main case), a stage merge, and a reland branch.
    make_repo "$T/rev/travel-app"
    make_repo "$T/stage/travel-app"
    make_repo "$T/reland/travel-app"
    local r
    for r in rev stage; do
        local b=chunk/5-demo
        [[ $r == stage ]] && b=stage/0-ground
        scratch_git "$T/$r/travel-app" switch -q -c "$b"
        echo x >"$T/$r/travel-app/x.txt"
        scratch_git "$T/$r/travel-app" add -A
        scratch_git "$T/$r/travel-app" commit -q -m 'feat: x' --no-verify
        scratch_git "$T/$r/travel-app" switch -q main
        scratch_git "$T/$r/travel-app" merge -q --no-ff --no-verify -m "merge: $b" -m "Chunk: $b" "$b"
    done
    local re="$T/reland/travel-app"
    echo y >"$re/y.txt"
    scratch_git "$re" add -A
    scratch_git "$re" commit -q -m 'feat: y' --no-verify
    scratch_git "$re" revert --no-edit HEAD >/dev/null
    scratch_git "$re" switch -q -c chunk/6-demo-r1
    scratch_git "$re" branch chunk/7-other
}

setup() {
    load helpers
    APP="$T/travel-app" DATA="$T/travel-data" E2E="$T/travel-data-e2e"
    WT="$APP/.claude/worktrees/c1" DATA_WT="$DATA/.claude/worktrees/c2" E2E_WT="$E2E/.claude/worktrees/s1"
    unset TRIP_DRIVER
}

main_run() { run_hook guard-git.sh "$(bash_input "$1" "${2:-$APP}")"; }
sub_run() { run_hook guard-git.sh "$(bash_input "$1" "${2:-$WT}" "${3:-implementer}")"; }

# A main-session-only form: allowed in the main session, denied to a subagent in a worktree.
main_only() { # main_only <command> [main cwd] [subagent cwd]
    main_run "$1" "${2:-$APP}"
    allowed
    sub_run "$1" "${3:-$WT}"
    denied git "main session only"
}

# ---------------------------------------------------------------- the canary

@test "canary: commit --no-verify --dry-run -F /dev/null is denied with [guard:git:canary]" {
    main_run 'git commit --no-verify --dry-run -F /dev/null'
    denied git:canary
    sub_run 'git commit --no-verify --dry-run -F /dev/null'
    denied git:canary
}

@test "a plain --no-verify commit is denied as [guard:git], not as the canary" {
    main_run 'git commit --no-verify -F msg.txt'
    denied git "--no-verify"
}

# ---------------------------------------------------------------- malformed input fails closed

@test "malformed: stdin that isn't JSON is denied" {
    run_hook guard-git.sh 'not json'
    denied git "malformed"
}

@test "malformed: a Bash call with no command string is denied" {
    run_hook guard-git.sh "$(hook_input Bash '{"command": 7}' "$APP")"
    denied git "malformed"
}

@test "malformed: a non-string agent_id is denied" {
    run_hook guard-git.sh "$(jq -nc --arg d "$APP" '{tool_name: "Bash",
        tool_input: {command: "git status"}, cwd: $d, agent_id: 5}')"
    denied git "malformed"
}

@test "an unrelated tool passes through" {
    run_hook guard-git.sh "$(hook_input Read '{"file_path": "a.txt"}' "$APP")"
    allowed
}

# ---------------------------------------------------------------- read-only, any shape

@test "read-only: plain, piped, env-prefixed and -C anywhere, from a subagent" {
    local c
    for c in 'git status' 'git log --oneline -5 | head -3' 'GIT_PAGER=cat git log -1' \
        "git -C $T/other log -1" "git -C $APP show HEAD" 'git diff $(git rev-parse HEAD)' \
        'git branch --show-current' 'git branch -a' 'git tag --list' 'git worktree list --porcelain' \
        'git config --get user.name' 'git remote -v' 'git stash list' 'git rev-parse HEAD | grep -q .' \
        'git ls-files | jq -R . | head' 'git merge-base --is-ancestor HEAD main' 'git fetch --help'; do
        sub_run "$c" "$APP"
        allowed || {
            echo "for: $c"
            return 1
        }
    done
}

@test "read-only gh: issue view/list, repo view and a GET gh api, from a subagent" {
    local c
    for c in 'gh issue view 3' 'gh issue list --label needs-owner' 'gh repo view' \
        'gh api repos/o/r/issues' 'gh api -X GET repos/o/r' 'gh api --method=get repos/o/r'; do
        sub_run "$c"
        allowed || {
            echo "for: $c"
            return 1
        }
    done
}

@test "unparseable shapes with only read-only git are allowed" {
    sub_run "sh -c 'git status'"
    allowed
    sub_run 'echo `git rev-parse HEAD`'
    allowed
    sub_run 'eval "git log -1"'
    allowed
}

# ---------------------------------------------------------------- every agent: allowed forms

@test "every agent: git add -- <explicit paths> in a worktree" {
    sub_run 'git add -- a.txt'
    allowed
    main_run 'git add -- a.txt b.txt'
    allowed
}

@test "denied: git add without -- , with ., -A or a glob" {
    local c
    for c in 'git add a.txt' 'git add -- .' 'git add -A' 'git add -- "*.txt"' 'git add -u -- a.txt'; do
        sub_run "$c"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
}

@test "every agent: commit -o <paths> -m / -F, and commit -F" {
    sub_run 'git commit -o a.txt -F msg.txt'
    allowed
    sub_run 'git commit -o a.txt -m "fix: x"'
    allowed
    sub_run 'git commit -q -F msg.txt'
    allowed
}

@test "denied: commit -a, --amend, or with no -m/-F" {
    local c
    for c in 'git commit -a -m x' 'git commit --amend -F m' 'git commit' 'git commit -o a.txt'; do
        sub_run "$c"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
}

@test "every agent: worktree add and remove under .claude/worktrees/" {
    sub_run "git -C $APP worktree add .claude/worktrees/c9 -b chunk/9-demo main" "$APP"
    allowed
    sub_run "git worktree add $APP/.claude/worktrees/c9 -b chunk/9-demo" "$WT"
    allowed
    sub_run "git -C $DATA worktree add .claude/worktrees/c9 -b chunk/9-demo" "$APP"
    allowed
    sub_run "git -C $APP worktree remove .claude/worktrees/c1" "$APP"
    allowed
}

@test "denied: worktree add outside .claude/worktrees/" {
    sub_run "git -C $APP worktree add ../elsewhere -b chunk/9-demo" "$APP"
    denied git ".claude/worktrees/"
    main_run "git worktree add /tmp/x -b chunk/9-demo"
    denied git ".claude/worktrees/"
}

@test "worktree add -B: allowed under travel-data-e2e/.claude/worktrees/ only" {
    main_run "git -C $E2E worktree add -B spike/2-demo .claude/worktrees/s2 main" "$E2E"
    allowed
    main_run "git worktree add -B chunk/1-demo .claude/worktrees/c1 main"
    denied git "-B"
    main_run "git -C $DATA worktree add -B chunk/2-demo .claude/worktrees/c2 main"
    denied git "-B"
}

@test "worktree remove --force: allowed under travel-data-e2e/.claude/worktrees/ only" {
    main_run "git -C $E2E worktree remove --force .claude/worktrees/s1" "$E2E"
    allowed
    main_run "git -C $E2E worktree remove --force $E2E/.claude/worktrees/gone" "$E2E"
    allowed
    main_run "git worktree remove --force .claude/worktrees/c1"
    denied git "--force"
    main_run "git -C $DATA worktree remove -f .claude/worktrees/c2"
    denied git "--force"
}

@test "every agent: gh issue create and comment" {
    sub_run 'gh issue create --title t --body-file b.md'
    allowed
    sub_run 'gh issue comment 4 --body-file b.md'
    allowed
}

# ---------------------------------------------------------------- fetch: anyone, from anywhere

@test "anyone: git fetch into FETCH_HEAD or remote-tracking refs, from a worktree or the main checkout" {
    local c d
    for c in 'git fetch' 'git fetch origin' 'git fetch -q origin main' 'git fetch --prune origin' \
        'git fetch origin chunk/1-demo' 'git fetch origin main:refs/remotes/origin/main' \
        "git fetch origin '+refs/heads/*:refs/remotes/origin/*'" 'git fetch --all' \
        'git fetch --multiple origin data' 'git fetch data main' "git fetch $T/travel-data main" \
        "git fetch origin 'refs/approvals/*:refs/approvals/*'" "git -C $DATA fetch origin"; do
        for d in "$APP" "$WT"; do
            main_run "$c" "$d"
            allowed || {
                echo "main, in $d, for: $c"
                return 1
            }
            sub_run "$c" "$d"
            allowed || {
                echo "subagent, in $d, for: $c"
                return 1
            }
        done
    done
}

@test "denied: a fetch refspec into a local branch or tag" {
    local c
    for c in 'git fetch origin main:main' 'git fetch origin main:refs/heads/main' \
        'git fetch origin +main:refs/heads/main' 'git fetch origin v1:refs/tags/v1' \
        'git fetch origin chunk/1-demo:chunk/1-demo'; do
        main_run "$c"
        denied git "never a local branch or tag" || {
            echo "for: $c"
            return 1
        }
        sub_run "$c"
        denied git "never a local branch or tag"
    done
}

@test "fetch: a harmless env var on the line is allowed; one that changes git's repo, identity or hooks isn't" {
    local c
    for c in 'GIT_TERMINAL_PROMPT=0 git fetch origin' 'env GIT_TERMINAL_PROMPT=0 git fetch -q origin main' \
        'export GIT_TERMINAL_PROMPT=0; git fetch origin' 'LC_ALL=C git fetch origin'; do
        sub_run "$c"
        allowed || {
            echo "for: $c"
            return 1
        }
    done
    for c in 'GIT_DIR=x git fetch origin' 'GIT_WORK_TREE=x git fetch origin' 'GIT_INDEX_FILE=x git fetch' \
        'GIT_CONFIG_GLOBAL=x git fetch' 'GIT_CONFIG_COUNT=1 git fetch' 'GIT_SSH_COMMAND=x git fetch' \
        'GIT_AUTHOR_NAME=x git fetch' 'GIT_COMMITTER_EMAIL=x git fetch' "export GIT_DIR=$APP/.git; git fetch"; do
        sub_run "$c"
        denied git "beside a git fetch" || {
            echo "for: $c"
            return 1
        }
    done
    sub_run 'source env.sh; git fetch origin'
    denied git "own Bash call"
    sub_run 'set -a; git fetch origin'
    denied git "own Bash call"
}

@test "fetch: --prune is denied where a fetch refspec names refs/approvals/ (A12)" {
    main_run "git fetch --prune origin 'refs/approvals/*:refs/approvals/*'"
    denied git "--prune"
}

# ---------------------------------------------------------------- read-only gh: anyone

@test "anyone: gh run list/view/watch, workflow list/view, pr view/list and a GET gh api" {
    local c
    for c in 'gh run list --workflow ci.yml --limit 1' 'gh run view 123 --json status' 'gh run view 123 --log-failed' \
        'gh run watch 123' 'gh workflow list' 'gh workflow view ci.yml' 'gh pr view 3' 'gh pr list' \
        'gh issue view 3 --comments' 'gh repo view o/r' 'gh api repos/o/r/actions/runs?per_page=1' \
        'gh -R o/r run list'; do
        main_run "$c"
        allowed || {
            echo "main, for: $c"
            return 1
        }
        sub_run "$c"
        allowed || {
            echo "subagent, for: $c"
            return 1
        }
    done
}

@test "gh writes stay main session only for subagents (run rerun, workflow run, issue close)" {
    local c
    for c in 'gh run rerun 123 --failed' 'gh workflow run e2e.yml -f sha=1' 'gh issue close 5'; do
        sub_run "$c"
        denied git "main session only" || {
            echo "for: $c"
            return 1
        }
    done
}

# ---------------------------------------------------------------- inside a chunk worktree: anyone

@test "worktree: restore, rm, update-index --chmod, archive and interpret-trailers, for anyone" {
    local c
    for c in 'git restore a.txt' 'git restore --staged -- a.txt' 'git restore --source=HEAD~1 -- a.txt' \
        'git rm a.txt' 'git rm --cached a.txt' 'git rm -rf -- schema' 'git rm -q --ignore-unmatch -- x.txt' \
        'git update-index --chmod=+x -- a.txt' 'git update-index --chmod=-x a.txt' \
        'git archive -o ../x.tar HEAD' 'git archive --format=tar.gz --prefix=x/ HEAD schema' \
        'git interpret-trailers --trailer "Refs: x" msg.txt' "git -C $WT restore a.txt"; do
        sub_run "$c"
        allowed || {
            echo "subagent, for: $c"
            return 1
        }
        main_run "$c" "$WT"
        allowed || {
            echo "main, for: $c"
            return 1
        }
    done
    main_run 'git interpret-trailers --trailer "Refs: x" msg.txt'
    allowed
}

@test "worktree: the denied neighbours of the worktree-local forms" {
    sub_run 'git update-index --assume-unchanged a.txt'
    denied git "--chmod=+x|-x"
    sub_run 'git update-index --chmod=+r -- a.txt'
    denied git "--chmod=+x|-x"
    sub_run 'git archive --remote=x HEAD'
    denied git "git archive [--format"
    sub_run 'git archive --exec=x --remote=y HEAD'
    denied git "--exec"
    sub_run 'git rm --pathspec-from-file=x'
    denied git "git rm [-r]"
    sub_run 'git interpret-trailers --in-place --trailer "Refs: x" msg.txt'
    denied git "print instead"
}

@test "worktree: git add -- <named directory> is allowed" {
    sub_run 'git add -- schema'
    allowed
    sub_run "git add -- schema/ a.txt"
    allowed
    sub_run "git -C $WT add -- schema" "$APP"
    allowed
    main_run 'git add -- schema' "$WT"
    allowed
}

@test "worktree: git add of the whole tree is still denied (., -A, --all, -u, the root)" {
    local c
    for c in 'git add .' 'git add -- .' 'git add -- ./' 'git add -A' 'git add --all' 'git add -u' \
        "git add -- $WT" 'git add -- ..'; do
        sub_run "$c"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
    sub_run 'git add -- ..' "$WT/schema"
    denied git "whole worktree"
    sub_run 'git add -A'
    denied git "never ., -A"
}

# ---------------------------------------------------------------- shapes into worktrees

@test "shape: git -C <worktree> and cd <worktree> && git, for travel-app and travel-data" {
    sub_run "git -C $WT commit -F msg.txt" "$APP"
    allowed
    sub_run "cd $WT && git commit -F msg.txt" "$APP"
    allowed
    sub_run "git -C $DATA_WT add -- a.txt" "$APP"
    allowed
    sub_run "cd $DATA_WT && git commit -o a.txt -F msg.txt" "$APP"
    allowed
}

@test "shape: inside a worktree, git merge main and git rebase main (any agent)" {
    sub_run "git -C $WT merge main"
    allowed
    sub_run "cd $WT && git rebase main" "$APP"
    allowed
    sub_run 'git merge --abort'
    allowed
}

@test "denied: git -C outside worktrees from a subagent (mutating)" {
    sub_run "git -C $APP commit -F msg.txt" "$WT"
    denied git "worktree"
    sub_run "cd $APP && git add -- a.txt" "$WT"
    denied git "worktree"
    sub_run "git -C $DATA commit -F m" "$WT"
    denied git "worktree"
}

@test "denied: a mutation in an unknown repo, even from the main session" {
    main_run "git -C $T/other commit -F m"
    denied git "repo"
}

@test "denied: a mutation after a cd that can't be resolved" {
    sub_run 'cd "$WT_DIR" && git commit -F m'
    denied git
}

# ---------------------------------------------------------------- main session only

@test "main only: switch" { main_only 'git switch chunk/3-merged'; }
@test "main only: checkout -b" { main_only 'git checkout -b chunk/8-demo main'; }
@test "main only: rebase (forms beyond the worktree's rebase main)" {
    main_only 'git rebase --onto main chunk/3-merged chunk/4-open'
}
@test "main only: merge --ff-only" { main_only 'git merge --ff-only chunk/3-merged'; }
@test "main only: merge --no-ff" { main_only 'git merge --no-ff -F msg.txt chunk/4-open'; }
@test "main only: merge --abort outside a worktree" {
    main_run 'git merge --abort'
    allowed
    sub_run "git -C $APP merge --abort" "$WT"
    denied git
}
@test "main only: push origin main" { main_only 'git push origin main'; }
@test "main only: revert --no-edit -m 1 <head merge> on main" {
    main_only 'git revert --no-edit -m 1 HEAD' "$T/rev/travel-app"
}
@test "main only: revert --no-edit <revert sha> as a reland branch's first commit" {
    local sha
    sha=$(git -C "$T/reland/travel-app" rev-parse HEAD)
    main_only "git revert --no-edit $sha" "$T/reland/travel-app"
}
@test "main only: revert --abort" { main_only 'git revert --abort'; }
@test "main only: gh run rerun <id> --failed" { main_only 'gh run rerun 123 --failed'; }
@test "main only: tag" { main_only 'git tag -a v0.1.0 -m v0.1.0'; }
@test "main only: push origin <tag>" { main_only 'git push origin v0.0.1'; }
@test "main only: branch -d <chunk branch> (merged)" { main_only 'git branch -d chunk/3-merged'; }
@test "main only: worktree prune" { main_only 'git worktree prune'; }
@test "main only: commit --allow-empty -F <file> on main" { main_only 'git commit --allow-empty -F msg.txt'; }
@test "main only: reset --keep origin/main on main" { main_only 'git reset --keep origin/main'; }
@test "main only: gh issue edit --add-label <the owner label>" { main_only 'gh issue edit 5 --add-label needs-owner'; }
@test "main only: gh issue edit --remove-label <the owner label>" {
    main_only 'gh issue edit 5 --remove-label needs-owner'
}
@test "main only: gh issue close" { main_only 'gh issue close 5'; }
@test "main only: gh issue reopen" { main_only 'gh issue reopen 5 --comment "CI log: red"'; }
@test "main only: gh workflow run" { main_only 'gh workflow run e2e.yml -R o/r -f sha=1234'; }
@test "main only: gh gist create of a file under .ai/spikes/public/" {
    main_only 'gh gist create .ai/spikes/public/note.md -d spike'
}
@test "main only: gh gist edit <id> --filename <name> <file> under .ai/spikes/public/" {
    main_only 'gh gist edit 1234 --filename note.md .ai/spikes/public/note.md'
}

# ---------------------------------------------------------------- main session only: the edges

@test "denied: revert -m 1 of a head that isn't a merge" {
    main_run 'git revert --no-edit -m 1 HEAD'
    denied git "merge"
}

@test "denied: revert -m 1 of something other than the head merge" {
    main_run 'git revert --no-edit -m 1 HEAD~1' "$T/rev/travel-app"
    denied git "head"
}

@test "denied: revert -m 1 of a stage/0-ground merge (A37)" {
    main_run 'git revert --no-edit -m 1 HEAD' "$T/stage/travel-app"
    denied git "stage/"
}

@test "denied: revert -m 1 off main" {
    main_run 'git revert --no-edit -m 1 HEAD' "$T/reland/travel-app"
    denied git "main"
}

@test "denied: revert <sha> on a branch that isn't a reland (-r<k>)" {
    git -C "$T/reland/travel-app" switch -q chunk/7-other
    main_run 'git revert --no-edit HEAD' "$T/reland/travel-app"
    local s=$status o=$output
    git -C "$T/reland/travel-app" switch -q chunk/6-demo-r1
    status=$s output=$o
    denied git "reland"
}

@test "denied: revert in any other form" {
    local c
    for c in 'git revert HEAD' 'git revert --no-edit HEAD~1' 'git revert -n HEAD' 'git revert --continue'; do
        main_run "$c" "$T/rev/travel-app"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
}

@test "denied: gh issue edit with any other label" {
    main_run 'gh issue edit 5 --add-label bug'
    denied git "owner label"
    main_run 'gh issue edit 5 --add-label needs-owner,bug'
    denied git "owner label"
    main_run 'gh issue edit 5 --title x'
    denied git
}

@test "denied: gh issue edit when the owner label isn't configured (fail closed)" {
    main_run 'gh issue edit 5 --add-label needs-owner' "$DATA"
    denied git "trip.ownerLabel"
}

# ---------------------------------------------------------------- repo labels and gh label create (M1)
# gh issue edit may also add/remove the repo:* labels (BUILD 4.1), main session only; gh label
# create is main-only and limited to BUILD 4.1's label set (plan deviation D-20).

@test "main only: gh issue edit --add-label repo:travel-app" { main_only 'gh issue edit 5 --add-label repo:travel-app'; }
@test "main only: gh issue edit --add-label repo:travel-data" { main_only 'gh issue edit 5 --add-label repo:travel-data'; }
@test "main only: gh issue edit --add-label repo:both" { main_only 'gh issue edit 5 --add-label repo:both'; }
@test "main only: gh issue edit --remove-label repo:travel-app" { main_only 'gh issue edit 5 --remove-label repo:travel-app'; }
@test "main only: gh issue edit --remove-label repo:travel-data" { main_only 'gh issue edit 5 --remove-label repo:travel-data'; }
@test "main only: gh issue edit --remove-label repo:both" { main_only 'gh issue edit 5 --remove-label repo:both'; }
@test "main only: a repo-label move in one command (--add-label repo:both --remove-label repo:travel-app)" {
    main_only 'gh issue edit 5 --add-label repo:both --remove-label repo:travel-app'
}
@test "main only: the owner label beside a repo label (--add-label needs-owner --remove-label repo:both)" {
    main_only 'gh issue edit 5 --add-label needs-owner --remove-label repo:both'
}
@test "main only: a comma list of allowed labels is split (--add-label repo:both,needs-owner)" {
    main_only 'gh issue edit 5 --add-label repo:both,needs-owner'
}

@test "denied: a repo label mixed with a label outside the set, an unknown repo label, or another flag" {
    local c
    for c in 'gh issue edit 5 --add-label repo:both --add-label tier:2' \
        'gh issue edit 5 --add-label repo:both,bug' \
        'gh issue edit 5 --add-label repo:other' \
        'gh issue edit 5 --add-label repo:both --title x'; do
        main_run "$c"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
}

@test "repo labels are allowed in the main session even where trip.ownerLabel is unset" {
    main_run 'gh issue edit 5 --add-label repo:both' "$DATA"
    allowed
    main_run 'gh issue edit 5 --add-label needs-owner' "$DATA"
    denied git "trip.ownerLabel"
}

@test "main only: gh label create tier:0" { main_only 'gh label create tier:0'; }
@test "main only: gh label create tier:3 --color --description" {
    main_only 'gh label create tier:3 --color 0e8a16 --description "Tier 3"'
}
@test "main only: gh label create tier:2 -c -d (short flags)" { main_only 'gh label create tier:2 -c 0e8a16 -d "Tier 2"'; }
@test "main only: gh label create milestone:v0.1" { main_only 'gh label create milestone:v0.1'; }
@test "main only: gh label create milestone:v0.0 and milestone:v0.12" {
    main_only 'gh label create milestone:v0.0'
    main_only 'gh label create milestone:v0.12'
}
@test "main only: gh label create stage:6 -R o/r" { main_only 'gh label create stage:6 -R o/r'; }
@test "main only: gh label create stage:0 --repo o/r" { main_only 'gh label create stage:0 --repo o/r'; }
@test "main only: gh label create repo:travel-app" { main_only 'gh label create repo:travel-app'; }
@test "main only: gh label create repo:travel-data" { main_only 'gh label create repo:travel-data'; }
@test "main only: gh label create repo:both" { main_only 'gh label create repo:both'; }

@test "denied: gh label create of a name outside BUILD 4.1's set, an unknown flag, or not exactly one name" {
    local c
    for c in 'gh label create tier:4' 'gh label create tier:x' 'gh label create milestone:v1.0' \
        'gh label create milestone:v0.01' 'gh label create stage:10' 'gh label create repo:other' \
        'gh label create needs-owner' 'gh label create bug' 'gh label create tier:1 --force' \
        'gh label create tier:1 tier:2' 'gh label create'; do
        main_run "$c"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
}

@test "denied: gh label edit and gh label delete, even of a set label" {
    main_run 'gh label edit tier:1'
    denied git
    main_run 'gh label delete tier:1'
    denied git
}

@test "denied: branch -d of an unmerged branch, branch -D, and a non-chunk branch" {
    main_run 'git branch -d chunk/4-open'
    denied git "merged"
    main_run 'git branch -D chunk/3-merged'
    denied git
    main_run 'git branch -d main'
    denied git "chunk/"
}

@test "denied: commit --allow-empty and reset --keep off main, or to another target" {
    main_run 'git commit --allow-empty -F msg.txt' "$WT"
    denied git "main"
    main_run 'git reset --keep HEAD~1'
    denied git "origin/main"
    main_run 'git reset --hard origin/main'
    denied git
}

@test "denied: gh run rerun without --failed" {
    main_run 'gh run rerun 123'
    denied git "--failed"
}

@test "denied: switch -C and checkout other than -b" {
    main_run 'git switch -C chunk/4-open main'
    denied git
    main_run 'git checkout chunk/4-open'
    denied git
    main_run 'git checkout -- a.txt'
    denied git
}

@test "denied: plain merge outside a worktree" {
    main_run 'git merge chunk/4-open'
    denied git
}

@test "denied: fetch from an unknown remote or a URL, forced, or with an unknown option" {
    main_run 'git fetch upstream main'
    denied git "origin"
    sub_run 'git fetch https://example.org/x.git main'
    denied git "configured remote"
    sub_run "git fetch 'ext::sh -c true' main"
    denied git "configured remote"
    main_run "git fetch $T/other main"
    denied git "project repo"
    main_run 'git fetch --force origin main'
    denied git "never forced"
    sub_run 'git fetch --upload-pack=x origin'
    denied git "git fetch [-q]"
    main_run 'git fetch --all origin'
    denied git "--all"
}

# ---------------------------------------------------------------- sandbox (travel-data-e2e)

@test "sandbox: push origin spike/<n>-* from the main session in the sandbox checkout" {
    main_run 'git push origin spike/1-demo' "$E2E"
    allowed
    main_run 'git push origin +spike/1-demo' "$E2E"
    allowed
}

@test "sandbox: spike-runner pushes +spike/<n>-* from a sandbox worktree (a reset branch)" {
    sub_run 'git push origin +spike/1-demo' "$E2E_WT" spike-runner
    allowed
    sub_run "git -C $E2E_WT push origin spike/1-demo" "$APP" spike-runner
    allowed
}

@test "sandbox: a spike-runner commit in a sandbox worktree" {
    sub_run 'git commit -F msg.txt' "$E2E_WT" spike-runner
    allowed
}

@test "sandbox: spike/* push by any other agent type is denied" {
    sub_run 'git push origin +spike/1-demo' "$E2E_WT" implementer
    denied git "push"
    sub_run 'git push origin spike/1-demo' "$E2E_WT" chunk-supervisor
    denied git "push"
}

@test "sandbox: spike/* push from travel-app is denied (main and spike-runner)" {
    main_run 'git push origin spike/1-demo'
    denied git "travel-data-e2e"
    sub_run 'git push origin +spike/1-demo' "$WT" spike-runner
    denied git
}

@test "sandbox: spike-runner can't push from the sandbox's main checkout" {
    sub_run "git -C $E2E push origin spike/1-demo" "$E2E_WT" spike-runner
    denied git
}

@test "sandbox: push origin main is allowed interactively (TRIP_DRIVER unset)" {
    main_run 'git push origin main' "$E2E"
    allowed
}

@test "sandbox: push origin main with TRIP_DRIVER=1 is denied" {
    export TRIP_DRIVER=1
    main_run 'git push origin main' "$E2E"
    denied git "TRIP_DRIVER"
}

@test "sandbox: a forced refspec other than spike/* is denied even there" {
    main_run 'git push origin +main' "$E2E"
    denied git "forced"
}

# ---------------------------------------------------------------- gists

@test "gist: a file outside .ai/spikes/public/ is denied" {
    main_run 'gh gist create .ai/spikes/private/note.md'
    denied git ".ai/spikes/public/"
    main_run 'gh gist create .ai/spikes/public/../private/note.md'
    denied git ".ai/spikes/public/"
    main_run 'gh gist edit 1234 --filename n.md a.txt'
    denied git ".ai/spikes/public/"
}

@test "gist: --public or -p is denied" {
    main_run 'gh gist create --public .ai/spikes/public/note.md'
    denied git "public"
    main_run 'gh gist create -p .ai/spikes/public/note.md'
    denied git "public"
}

@test "gist: the editor form of gist edit and a stdin create are denied" {
    main_run 'gh gist edit 1234'
    denied git
    main_run 'gh gist create -'
    denied git
}

# ---------------------------------------------------------------- gh pr and mutating gh api

@test "denied for everyone: every gh pr subcommand but view and list" {
    local c
    for c in 'gh pr create --fill' 'gh pr merge 3' 'gh pr checkout 3' 'gh pr close 3'; do
        main_run "$c"
        denied git "gh pr" || {
            echo "for: $c"
            return 1
        }
        sub_run "$c"
        denied git "gh pr"
    done
}

@test "denied for everyone: mutating gh api (-X non-GET, -f, -F, --input)" {
    local c
    for c in 'gh api -X POST repos/o/r/issues' 'gh api --method PATCH repos/o/r' \
        'gh api --method=DELETE repos/o/r/git/refs/heads/main' 'gh api repos/o/r/issues -f title=x' \
        'gh api repos/o/r/merges -F base=main' 'gh api repos/o/r/pulls --input body.json' \
        'gh api graphql -f query=x'; do
        main_run "$c"
        denied git "gh api" || {
            echo "for: $c"
            return 1
        }
        sub_run "$c"
        denied git "gh api"
    done
}

# ---------------------------------------------------------------- refs/approvals (A12)

@test "A12: update-ref of refs/approvals/* is denied" {
    main_run 'git update-ref refs/approvals/chunk/1-demo HEAD'
    denied git "refs/approvals"
    sub_run 'git update-ref refs/approvals/chunk/1-demo HEAD'
    denied git "refs/approvals"
}

@test "A12: a push refspec naming refs/approvals/ is denied" {
    main_run 'git push origin refs/approvals/chunk/1-demo'
    denied git "refs/approvals"
    main_run 'git push origin HEAD:refs/approvals/chunk/1-demo'
    denied git "refs/approvals"
}

@test "A12: push --mirror is denied" {
    main_run 'git push --mirror origin'
    denied git "mirror"
}

@test "A12: a forced fetch into refs/approvals/ is denied" {
    main_run "git fetch origin '+refs/approvals/*:refs/approvals/*'"
    denied git "refs/approvals"
    main_run "git fetch -f origin 'refs/approvals/*:refs/approvals/*'"
    denied git "refs/approvals"
}

@test "A12: a non-origin fetch into refs/approvals/ is denied" {
    main_run "git fetch upstream 'refs/approvals/*:refs/approvals/*'"
    denied git "refs/approvals"
}

@test "A12: running scripts/approve is denied, in any spelling" {
    local c
    for c in 'scripts/approve chunk/1-demo' './scripts/approve chunk/1-demo' \
        "$APP/scripts/approve x" 'bash scripts/approve x' 'cd .. && scripts/approve x' \
        "sh -c 'scripts/approve x'"; do
        main_run "$c"
        denied git "scripts/approve" || {
            echo "for: $c"
            return 1
        }
        sub_run "$c"
        denied git "scripts/approve"
    done
}

# ---------------------------------------------------------------- denied everywhere: shapes

@test "denied: an env-var prefix on a mutating command" {
    main_run 'LEFTHOOK=0 git commit -F msg.txt'
    denied git "env"
    main_run 'env LEFTHOOK=0 git push origin main'
    denied git "env"
    sub_run 'GH_TOKEN=x gh issue create --title t --body b'
    denied git "env"
}

@test "denied: -c core.hooksPath= on a mutating command" {
    main_run 'git -c core.hooksPath=/dev/null commit -F msg.txt'
    denied git "core.hooksPath"
}

@test "denied: -c wrapper.* on a mutating command" {
    main_run 'git -c wrapper.identity=none commit -F msg.txt'
    denied git "wrapper"
}

@test "denied: --no-verify and -n on mutating commands" {
    main_run 'git push --no-verify origin main'
    denied git "--no-verify"
    sub_run 'git commit -n -F msg.txt'
    denied git "-n"
    sub_run 'git commit -nF msg.txt'
    denied git "-n"
}

@test "denied: refspecs naming main from a subagent" {
    sub_run 'git push origin main'
    denied git
    sub_run 'git push origin chunk/1-demo:main'
    denied git
    sub_run 'git fetch origin main:main'
    denied git "remote-tracking"
}

@test "denied: +-forced refspecs and --force" {
    main_run 'git push origin +main'
    denied git "forced"
    main_run 'git push --force origin main'
    denied git "force"
    main_run 'git push --force-with-lease origin main'
    denied git "force"
}

@test "denied: a force push inside an if-then body (the reserved word is not the program)" {
    main_run 'if true; then git push --force origin main; fi'
    denied git "force"
}

@test "denied: agents push nothing (a chunk branch)" {
    sub_run 'git push origin chunk/1-demo'
    denied git "push"
    main_run 'git push origin chunk/1-demo'
    denied git
}

@test "main checkout: the worktree-local forms are denied there, naming the worktree form" {
    local c
    for c in 'git restore a.txt' 'git rm a.txt' 'git rm --cached a.txt' \
        'git update-index --chmod=+x -- a.txt' 'git archive -o /tmp/x.tar HEAD'; do
        main_run "$c"
        denied git "chunk worktree" || {
            echo "for: $c"
            return 1
        }
    done
    main_run 'git add -- .ai'
    denied git "not directories"
}

@test "denied: mutating subcommands not on the allowlist" {
    local c
    for c in 'git reset --hard' 'git clean -f' 'git cherry-pick HEAD' 'git stash' 'git rm a.txt' \
        'git pull' 'git restore a.txt' 'git am x.patch' 'git gc' 'git remote add x y' \
        'git config user.name x' 'git branch chunk/9-x' 'git tag -d v0.0.1' 'git notes add -m x' \
        'gh repo delete o/r' 'gh release create v1' 'gh label create x' 'gh secret set X'; do
        main_run "$c"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
}

@test "denied: unparseable shapes holding a mutating git/gh subcommand" {
    local c
    for c in "sh -c 'git push origin main'" "bash -c \"git -C $WT commit -F m\"" \
        'eval "git commit -F m"' 'echo `git push origin main`' 'x=$(echo $(git commit -F m))' \
        'echo $(git commit -F m)' "sh -c 'gh pr create'"; do
        main_run "$c"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
}

@test "denied: a mutating command with an argument the guard can't evaluate, saying to run it first" {
    sub_run 'git commit -F "$MSG"'
    denied git "run the substitution on its own first"
    sub_run 'git add -- $(cat files.txt)'
    denied git "literal value"
    sub_run 'git fetch origin "$BRANCH"'
    denied git "run the substitution on its own first"
    main_run "git worktree add \$(pwd)/.claude/worktrees/c9 -b chunk/9-demo"
    denied git "literal value"
}

@test "a heredoc body is data, not commands" {
    sub_run "cat > notes.md <<'END'
git push origin main
END
git status"
    allowed
}

@test "every command in a compound line is checked" {
    sub_run 'git status && git push origin main'
    denied git
    sub_run 'git add -- a.txt && git commit -F msg.txt'
    allowed
}

# ---------------------------------------------------------------- shapes the review lens found

@test "gh global flags before the group don't skip the checks" {
    sub_run 'gh --repo o/r issue close 1'
    denied git "main session only"
    main_run 'gh -R o/r pr merge 1'
    denied git "gh pr"
    main_run 'gh --repo=o/r api -X POST repos/o/r/issues'
    denied git "gh api"
    sub_run 'gh -R o/r issue view 1'
    allowed
}

@test "exported or bare env assignments beside a mutating command are denied" {
    local c
    for c in "export GIT_DIR=$APP/.git; git commit -o a.txt -m x" 'export LEFTHOOK=0; git commit -m x' \
        'declare -x LEFTHOOK=0; git commit -m x' 'LEFTHOOK=0; git commit -m x' 'set -a; git commit -m x'; do
        sub_run "$c"
        denied git "env" || {
            echo "for: $c"
            return 1
        }
    done
    sub_run 'export PAGER=cat; git log -1'
    allowed
}

@test "a cd counts only through an && chain" {
    local c
    for c in "(cd $WT); git commit -m x" "cd $WT | cat; git commit -m x" "cd $WT & git commit -m x" \
        "false && cd $WT; git commit -m x" "cd $WT; git commit -m x" "true || cd $WT && git commit -m x"; do
        sub_run "$c" "$APP"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
    sub_run "cd $WT && git add -- a.txt && git commit -m x" "$APP"
    allowed
}

@test "commands run by find -exec, setsid, flock, pnpm exec, env -S, xargs or a piped shell are checked" {
    local c
    for c in 'find . -maxdepth 0 -exec git push origin chunk/1-demo \;' 'setsid git push origin chunk/1-demo' \
        'flock /tmp/l git push origin chunk/1-demo' 'pnpm exec git push origin chunk/1-demo' \
        'npx git push origin x' "env -S 'git push origin x'" "echo 'git push origin x' | bash" \
        "bash <<<'git push origin x'" 'echo --no-verify | xargs git commit -m x' \
        "bash <<'END'
git push origin x
END"; do
        sub_run "$c"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
}

@test "a computed program name with a mutating git subcommand is denied" {
    local c
    for c in "\$'git' push origin x" '{git,push,origin,x}' '$(echo git) push origin x' 'G=git; $G push origin x'; do
        sub_run "$c"
        denied git || {
            echo "for: $c"
            return 1
        }
    done
}

@test "main-session rebase --exec / -x is denied" {
    main_run "git rebase --exec 'git push --force origin main' main"
    denied git "exec"
    main_run 'git rebase -x true main'
    denied git "exec"
}

@test "A37: a stage merge whose message doesn't name the branch is still found (HEAD^2 is the stage tip)" {
    local r="$T/stage2/travel-app"
    make_repo "$r"
    scratch_git "$r" switch -q -c stage/1-guiding
    echo z >"$r/z.txt"
    scratch_git "$r" add -A
    scratch_git "$r" commit -q -m 'feat: z' --no-verify
    scratch_git "$r" switch -q main
    scratch_git "$r" merge -q --no-ff --no-verify -m 'merge: the guiding baseline' stage/1-guiding
    main_run 'git revert --no-edit -m 1 HEAD' "$r"
    denied git "stage/"
}

@test "-c keys that run commands are denied even on read-only git" {
    sub_run "git -c core.pager='git push origin chunk/1-demo #' log -1"
    denied git "core.pager"
    sub_run 'git -c alias.l=log l'
    denied git "alias"
    sub_run 'git -c color.ui=never log -1'
    allowed
}

# ---------------------------------------------------------------- the deployment's settings (#22)

@test "read-only for anyone: gh variable list and get" {
    main_run 'gh variable list -R o/travel-app'
    allowed
    sub_run 'gh variable get APP_NAME -R o/travel-app'
    allowed
}

@test "interactive main only: gh variable set of each phase-1 deploy variable" {
    local n
    for n in SOURCE_REPO APP_NAME APP_SHORT_NAME APP_THEME_COLOR; do
        main_run "gh variable set $n -R o/travel-app -b value"
        allowed || { echo "for $n"; return 1; }
    done
    main_run "gh variable set APP_THEME_COLOR --body '#0aa5b8' --repo o/travel-app"
    allowed
    main_run 'gh -R o/travel-app variable set APP_NAME -b Trip'
    allowed
    sub_run 'gh variable set APP_NAME -R o/travel-app -b Trip'
    denied git "main session only"
    export TRIP_DRIVER=1
    main_run 'gh variable set APP_NAME -R o/travel-app -b Trip'
    denied git "TRIP_DRIVER"
}

@test "deploy variables: other names, shapes and repos are denied" {
    local c
    for c in 'gh variable set RELAY_URL -R o/travel-app -b wss://relay.example.com' \
        'gh variable set EXTRA_HOSTS -R o/travel-app -b h.example' \
        'gh variable set TRAVEL_APP_CONFIG -R o/travel-app -b {}' \
        'gh variable set PUSH_SENDER_URL -R o/travel-app -b https://push.example.com' \
        'gh variable set VAPID_PUBLIC_KEY -R o/travel-app -b k' \
        'gh variable set RELAY_TOPIC_ROOT -R o/travel-app -b t'; do
        main_run "$c"
        denied git "phase-1" || { echo "for: $c"; return 1; }
    done
    for c in 'gh variable set APP_NAME -R o/travel-app' \
        'gh variable set APP_NAME -R o/travel-app -f vars.env' \
        'gh variable set APP_NAME -R o/travel-app --env-file vars.env' \
        'gh variable set APP_NAME -b x --org o' \
        'gh variable set APP_NAME -R o/travel-app -b x --env prod' \
        'gh variable set APP_NAME -R o/travel-app -b x -b y' \
        'gh variable set APP_NAME SOURCE_REPO -R o/travel-app -b x' \
        'gh variable set APP_NAME -R o/travel-app -b x --visibility all' \
        'gh --hostname h.example variable set APP_NAME -b x -R o/travel-app' \
        'gh variable set APP_NAME -b=x -R o/travel-app' \
        'gh variable set APP_NAME -bx -R o/travel-app' \
        'gh variable set APP_NAME -b x -Ro/travel-app'; do
        main_run "$c"
        denied git "gh variable set" || { echo "for: $c"; return 1; }
    done
    for c in 'gh variable set APP_NAME -b x' 'gh variable set APP_NAME -R o/travel-data -b x' \
        'gh -R o/travel-data variable set APP_NAME -R o/travel-app -b x'; do
        main_run "$c"
        denied git "travel-app" || { echo "for: $c"; return 1; }
    done
    main_run 'gh variable delete APP_NAME -R o/travel-app'
    denied git "allowlist"
}

@test "interactive main only: gh api -X POST repos/<owner>/travel-app/pages -f build_type=workflow" {
    main_run 'gh api -X POST repos/o/travel-app/pages -f build_type=workflow'
    allowed
    sub_run 'gh api -X POST repos/o/travel-app/pages -f build_type=workflow'
    denied git "main session only"
    export TRIP_DRIVER=1
    main_run 'gh api -X POST repos/o/travel-app/pages -f build_type=workflow'
    denied git "TRIP_DRIVER"
}

@test "Pages enable: any other mutating gh api form stays denied" {
    local c
    for c in 'gh api -X POST repos/o/travel-data/pages -f build_type=workflow' \
        'gh api -X PUT repos/o/travel-app/pages -f build_type=workflow' \
        'gh api -X DELETE repos/o/travel-app/pages' \
        'gh api -X POST repos/o/travel-app/pages -f build_type=legacy' \
        'gh api -X POST repos/o/travel-app/pages -f build_type=workflow -f source=x' \
        'gh api -X POST repos/o/travel-app/pages/builds' \
        'gh api --method POST repos/o/travel-app/pages -f build_type=workflow' \
        'gh --hostname h.example api -X POST repos/o/travel-app/pages -f build_type=workflow' \
        'gh -R o/travel-data api -X POST repos/o/travel-app/pages -f build_type=workflow'; do
        main_run "$c"
        denied git "gh api" || { echo "for: $c"; return 1; }
    done
}

@test "text scan: a mutating command in \$(...) after a read-only prefix is denied" {
    local c
    for c in "echo 'gh issue list \$(git push origin HEAD:main)' | sh" \
        "echo 'gh variable get X \$(gh variable set RELAY_URL -b x -R o/travel-app)' | sh" \
        "echo 'git log \$(git push origin HEAD:main)' | sh"; do
        sub_run "$c"
        denied git || { echo "for: $c"; return 1; }
    done
}
