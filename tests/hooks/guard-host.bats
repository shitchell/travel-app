#!/usr/bin/env bats
# guard-host.sh (PreToolUse Bash; plan v0.2 C17 deliverable 4; S7S-01): a wrapper over
# lib/guard-host.mjs in guard-git's style. With TRIP_DRIVER=1 it denies ssh (any destination),
# and scp and rsync with a remote operand (host:... or user@host:...), alone or inside a compound
# command, with a [guard:host] message naming the allowed form: report the need to L0; the
# interactive unit does it. Local rsync and everything without TRIP_DRIVER pass. One bite test
# per denied form.

setup() {
    load helpers
    CWD="$BATS_TEST_TMPDIR"
    unset TRIP_DRIVER
}

# deny_host <command> [agent_type]: with TRIP_DRIVER=1 the hook denies it as [guard:host], and
# the reason names the allowed form (L0, the interactive unit).
deny_host() {
    TRIP_DRIVER=1 run_hook guard-host.sh "$(bash_input "$1" "$CWD" "${2:-}")"
    echo "$output"
    denied host "L0"
    denied host "interactive unit"
}

# allow_host <command>: the hook stays silent (no TRIP_DRIVER unless the caller exported it).
allow_host() {
    run_hook guard-host.sh "$(bash_input "$1" "$CWD")"
    echo "$output"
    allowed
}

HOST_FORMS=(
    'ssh host'
    'ssh user@host uptime'
    'ssh -p 2222 host'
    'scp f host:/x'
    'scp host:/x f'
    'rsync -a d user@host:/x'
    'rsync -a host:/x d'
    'cd x && ssh host'
    'ls; scp f host:/x'
    'cd x && rsync -a d user@host:/x'
)

@test "the hook is a .sh wrapper over lib/guard-host.mjs, wired on PreToolUse Bash with onFailure block" {
    [ -x "$HOOKS/guard-host.sh" ]
    [ -f "$HOOKS/lib/guard-host.mjs" ]
    grep -qF 'lib/guard-host.mjs' "$HOOKS/guard-host.sh"
    jq -e '[.hooks.PreToolUse[] | select(.matcher | split("|") | index("Bash")) | .hooks[]
            | select(.command | contains("guard-host.sh")) | select(.onFailure == "block")]
           | length == 1' "$ROOT/.claude/settings.json"
}

@test "TRIP_DRIVER=1: ssh host is denied" { deny_host 'ssh host'; }
@test "TRIP_DRIVER=1: ssh user@host with a command is denied" { deny_host 'ssh user@host uptime'; }
@test "TRIP_DRIVER=1: ssh with an option before the destination is denied" { deny_host 'ssh -p 2222 host'; }
@test "TRIP_DRIVER=1: scp f host:/x (remote target) is denied" { deny_host 'scp f host:/x'; }
@test "TRIP_DRIVER=1: scp host:/x f (remote source) is denied" { deny_host 'scp host:/x f'; }
@test "TRIP_DRIVER=1: rsync -a d user@host:/x is denied" { deny_host 'rsync -a d user@host:/x'; }
@test "TRIP_DRIVER=1: rsync -a host:/x d (remote source) is denied" { deny_host 'rsync -a host:/x d'; }
@test "TRIP_DRIVER=1: ssh inside a compound command (cd x && ssh host) is denied" { deny_host 'cd x && ssh host'; }
@test "TRIP_DRIVER=1: scp inside a compound command (ls; scp f host:/x) is denied" { deny_host 'ls; scp f host:/x'; }
@test "TRIP_DRIVER=1: rsync inside a compound command (cd x && rsync -a d user@host:/x) is denied" {
    deny_host 'cd x && rsync -a d user@host:/x'
}
@test "TRIP_DRIVER=1: a subagent's ssh host is denied too" { deny_host 'ssh host' implementer; }

@test "TRIP_DRIVER=1: local rsync -a a/ b/ passes" {
    export TRIP_DRIVER=1
    allow_host 'rsync -a a/ b/'
}

@test "TRIP_DRIVER=1: local rsync inside a compound command passes" {
    export TRIP_DRIVER=1
    allow_host 'cd x && rsync -a a/ b/'
}

@test "TRIP_DRIVER=1: a command with no ssh, scp or rsync passes" {
    export TRIP_DRIVER=1
    allow_host 'ls -la'
}

@test "without TRIP_DRIVER every host form passes" {
    local c bad=()
    [ -x "$HOOKS/guard-host.sh" ]
    for c in "${HOST_FORMS[@]}"; do
        run_hook guard-host.sh "$(bash_input "$c" "$CWD")"
        [[ $status -eq 0 && -z $output ]] || bad+=("$c => exit $status: $output")
    done
    printf '%s\n' "${bad[@]}"
    [ "${#bad[@]}" -eq 0 ]
}

@test "without TRIP_DRIVER local rsync passes" {
    allow_host 'rsync -a a/ b/'
}
