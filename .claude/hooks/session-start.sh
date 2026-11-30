#!/usr/bin/env bash
# SessionStart hook (BUILD 7.2; 4.6), adapted from ai-infra's session-start-state.sh: it makes
# the handoff unmissable to the reader, at the moment course correction is cheapest.
#
# Prints (stdout becomes session context):
#   - a warning when a driver is running and TRIP_DRIVER is unset (BUILD 3.1): this session
#     must only report, until `scripts/next-unit --stop`;
#   - STATE.md's machine-read fields and its Next action, Where we are and Open questions;
#   - a staleness warning when STATE.md's mtime is older than main's head commit time
#     (`git log -1 --format=%ct main`), or when STATE.md is missing. STATE.md is gitignored, so
#     ai-infra's `git log -- .ai/STATE.md` dating would always read 0 and never warn;
#   - owner-question issues answered (a comment) or closed since the last session, and
#     refs/approvals/* records new or changed since then, to resume first. The owner label
#     (BUILD's needs-<owner>) is machine-local, not tracked: `git config trip.ownerLabel <label>`
#     (or TRIP_OWNER_LABEL), since an owner's name can't pass the genericness gate.
# The last session's time and approval refs are kept in the git common dir
# (trip-session-start/), outside the work tree. It reads local refs only (no fetch).
# It always exits 0: a hook failure must not block a session.
set -uo pipefail

common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 0
main=$(cd "$common/.." && pwd -P)
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
scripts=$(cd "$here/../../scripts" 2>/dev/null && pwd)
state=$main/.ai/STATE.md
seen=$common/trip-session-start
mkdir -p "$seen" 2>/dev/null

echo "=== travel-app handoff ($main) ==="

# A driver running beside an interactive session.
if [[ -z ${TRIP_DRIVER:-} && -x $scripts/l0-running ]] &&
    drivers=$(cd "$main" && "$scripts/l0-running" --drivers); then
    echo "WARNING: a driver (scripts/next-unit) is running:"
    printf '  %s\n' "$drivers"
    echo "  Only one L0 runs at a time. Do nothing but report: tell the owner to run"
    echo "  scripts/next-unit --stop, then start again."
fi

if [[ ! -f $state ]]; then
    echo "WARNING: $state is missing. The driver stops on a missing STATE.md."
    echo "  Rebuilding it is an interactive L0's job: from .ai/STATE.template.md, git, the"
    echo "  issues and refs/approvals/* (BUILD stage 0 step 6). Never copy a blank template over"
    echo "  a lost STATE.md without reconstructing it."
else
    state_epoch=$(stat -c %Y "$state" 2>/dev/null || echo 0)
    main_epoch=$(git -C "$main" log -1 --format=%ct main 2>/dev/null || echo 0)
    if ((${main_epoch:-0} > ${state_epoch:-0})); then
        behind=$(((main_epoch - state_epoch) / 60))
        echo "WARNING: STATE.md is stale: its mtime is ${behind} min older than main's head commit."
        echo "  Reconciling it with git log main is your first task, not an aside."
    fi
    echo
    grep -E '^(stop|waiting|lastPushed|next):' "$state"
    echo
    awk '
        /^## /               { p = 0 }
        /^## Next action/    { p = 1 }
        /^## Where we are/   { p = 1 }
        /^## Open questions/ { p = 1 }
        p' "$state" | grep -vE '^(stop|waiting|lastPushed|next):' | sed '/^$/N;/^\n$/D'
fi

# Since the last session: owner-question issues answered or closed, approval records new or changed.
last=$(cat "$seen/last" 2>/dev/null || true)
now=$(date +%s)
approvals_now=$(git -C "$main" for-each-ref --format='%(refname) %(objectname)' 'refs/approvals/' 2>/dev/null)
if [[ -z $last ]]; then
    echo
    echo "(First session seen here: answered issues and new approval records are listed from the next one.)"
else
    label=${TRIP_OWNER_LABEL:-$(git -C "$main" config --get trip.ownerLabel 2>/dev/null)}
    if [[ -z $label ]]; then
        echo
        echo "(Owner questions not listed: set the owner label with git config trip.ownerLabel <label>.)"
    elif command -v gh >/dev/null && issues=$(cd "$main" && timeout 20 gh issue list --label "$label" \
        --state all --limit 100 --json number,title,state,closedAt,comments 2>/dev/null); then
        changed=$(jq -r --argjson since "$last" '
            .[] | select(
                ((.closedAt // "") != "" and (.closedAt | fromdateiso8601) > $since)
                or any(.comments[]?; (.createdAt | fromdateiso8601) > $since))
            | "  #\(.number) [\(.state | ascii_downcase)] \(.title)"' <<<"$issues" 2>/dev/null)
        if [[ -n $changed ]]; then
            echo
            echo "$label issues answered or closed since the last session (resume these first):"
            printf '%s\n' "$changed"
        fi
    else
        echo
        echo "(Couldn't list $label issues: gh unavailable or offline.)"
    fi
    approvals_changed=$(comm -13 <(sort "$seen/approvals" 2>/dev/null) <(sort <<<"$approvals_now") |
        grep -v '^$' | awk '{ sub("^refs/approvals/", "", $1); print "  " $1 " (" substr($2, 1, 12) ")" }')
    if [[ -n $approvals_changed ]]; then
        echo
        echo "Approval records new or changed since the last session (merge these first):"
        printf '%s\n' "$approvals_changed"
    fi
fi
printf '%s\n' "$now" >"$seen/last" 2>/dev/null
printf '%s\n' "$approvals_now" >"$seen/approvals" 2>/dev/null

echo "==="
exit 0
