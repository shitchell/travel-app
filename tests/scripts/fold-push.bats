#!/usr/bin/env bats
# scripts/data-ci/fold-push (residue C10-07; `.ai/reports/c10-contract.md`; DESIGN §11.4 "CI" and
# "Push races"; spike 1 §4-5): the committing job's fold -> orphan bundle -> atomic push, run with
# the bundled CLI in clones of a bare origin. Proof is the --report JSON, the origin's refs and the
# bundle commit; the one log line read is the `fold-ran:` line BUILD §4.5 requires printed.

load fixtures/c10/helpers

setup_file() { c10_bundle_cli; }

setup() {
    c10_git_env
    c10_seed_origin
}

@test "first run on fresh data: pushed; main gains one fold commit adding ~demo/state; bundle is one parentless commit holding only bundle.json" {
    c10_clone w
    fold_push "$T/w"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(report .result)" = pushed ]
    [ "$(report .run)" = local ]
    main=$(remote_sha main)
    # One commit on top of the seed: the fold, adding exactly the overlay's state files.
    [ "$(git -C "$ORIGIN" rev-list --count "$SEED..$main")" -eq 1 ]
    [ "$(git -C "$ORIGIN" rev-parse "$main^")" = "$SEED" ]
    [ "$(git -C "$ORIGIN" log -1 --format=%s "$main")" = "chore(fold): fold ops" ]
    expected=$(printf 'A\t%s\n' "~demo/state/clock.json" "~demo/state/quarantine.json" \
        "~demo/state/ticks.json" "~demo/state/watermark.json")
    [ "$(git -C "$ORIGIN" diff --name-status "$SEED" "$main")" = "$expected" ]
    # The bundle branch: one commit, no parent, only bundle.json.
    bundle=$(remote_sha bundle)
    [ -n "$bundle" ]
    [ "$(git -C "$ORIGIN" rev-list --count "$bundle")" -eq 1 ]
    [ "$(git -C "$ORIGIN" rev-list --parents -n 1 "$bundle")" = "$bundle" ]
    [ "$(git -C "$ORIGIN" ls-tree -r --name-only "$bundle")" = bundle.json ]
    version=$(bundle_of "$bundle" | jq -r .version)
    [[ $version =~ ^sha256-[0-9a-f]{64}$ ]]
    [ "$version" = "$(report '.attempts[-1].bundle.version')" ]
    # The report names what it pushed.
    [ "$(report .main)" = "$main" ]
    [ "$(report .bundleCommit)" = "$bundle" ]
    [ "$(report '.attempts | length')" -eq 1 ]
    [ "$(report '.attempts[0].n')" -eq 1 ]
    [ "$(report '.attempts[0].head')" = "$SEED" ]
    [ "$(report '.attempts[0].committed')" = true ]
    [ "$(report '.attempts[0].push')" = pushed ]
    # fold-ran: the watermark reached the op line count (2 lines in device A's file).
    [ "$(report '.attempts[0].foldRan.opLines')" -eq 2 ]
    [ "$(report '.attempts[0].foldRan.watermark')" -eq 2 ]
    [ "$(report '.attempts[0].foldRan.files')" -eq 1 ]
    [[ $output == *"fold-ran: run local attempt 1: op_lines=2 watermark=2 PASS"* ]]
}

@test "run again with nothing new: exit 0, nothing-to-fold, remote refs unchanged; run is GITHUB_RUN_ID/GITHUB_RUN_ATTEMPT" {
    c10_clone w
    fold_push "$T/w"
    [ "$status" -eq 0 ]
    [ "$(report .result)" = pushed ]
    before=$(remote_refs)
    export GITHUB_RUN_ID=4242 GITHUB_RUN_ATTEMPT=3
    fold_push "$T/w"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(report .result)" = nothing-to-fold ]
    [ "$(remote_refs)" = "$before" ]
    [ "$(report .run)" = 4242/3 ]
    [ "$(report '.attempts | length')" -eq 1 ]
    [ "$(report '.attempts[0].push')" = nothing-to-fold ]
    [ "$(report '.attempts[0].committed')" = false ]
    [ "$(report .main)" = "$(remote_sha main)" ]
    [ "$(report '.attempts[0].foldRan.opLines')" -eq 2 ]
    [ "$(report '.attempts[0].foldRan.watermark')" -eq 2 ]
    [[ $output == *"fold-ran: run 4242/3 attempt 1: op_lines=2 watermark=2 PASS"* ]]
}

@test "a fold that skips a machine op (C15): the bundle counts it; a re-fold exits nothing-to-fold and keeps that count" {
    c10_clone w
    fold_push "$T/w"
    [ "$status" -eq 0 ]
    add_ops "$T/w" s7.jsonl "$OPS_A"
    commit_push "$T/w" "a seeded op on a ticked task" >/dev/null
    fold_push "$T/w"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(report .result)" = pushed ]
    [ "$(report '.attempts[0].applyOps.skipped')" -eq 1 ]
    bundle=$(remote_sha bundle)
    [ "$(bundle_of "$bundle" | jq '.overlays["~demo"].skippedMachineOps')" -eq 1 ]
    before=$(remote_refs)
    fold_push "$T/w"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(report .result)" = nothing-to-fold ]
    [ "$(report '.attempts[0].push')" = nothing-to-fold ]
    [ "$(remote_refs)" = "$before" ]
    [ "$(bundle_of "$(remote_sha bundle)" | jq '.overlays["~demo"].skippedMachineOps')" -eq 1 ]
}

@test "ops pushed by another clone: one fold commit on top; watermark reaches every op line; every op id is a clock entry in the bundle; tail empty" {
    c10_clone w
    fold_push "$T/w"
    [ "$status" -eq 0 ]
    c10_clone x
    add_ops "$T/x" a3.jsonl "$OPS_A"
    add_ops "$T/x" b4.jsonl "$OPS_B"
    ops=$(commit_push "$T/x" "ops from two devices")
    fold_push "$T/x"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(report .result)" = pushed ]
    main=$(remote_sha main)
    [ "$(git -C "$ORIGIN" rev-parse "$main^")" = "$ops" ]
    [ "$(git -C "$ORIGIN" log -1 --format=%s "$main")" = "chore(fold): fold ops" ]
    [ "$(report '.attempts[-1].committed')" = true ]
    # fold-ran over both op files: 3 lines for device A, 1 for device B.
    [ "$(report '.attempts[-1].foldRan.opLines')" -eq 4 ]
    [ "$(report '.attempts[-1].foldRan.watermark')" -eq 4 ]
    [ "$(report '.attempts[-1].foldRan.files')" -eq 2 ]
    watermark=$(git -C "$ORIGIN" show "$main:~demo/state/watermark.json" | jq -cS .files)
    [ "$watermark" = "$(jq -ncS --arg a "ops/$DEV_A/2026-10.jsonl" --arg b "ops/$DEV_B/2026-10.jsonl" \
        '{($a): 3, ($b): 1}')" ]
    # The bundle: still one parentless commit, every op id a clock entry, nothing in the tail.
    bundle=$(remote_sha bundle)
    [ "$(git -C "$ORIGIN" rev-list --count "$bundle")" -eq 1 ]
    [ "$(clock_ops "$bundle")" = "$(printf '%s\n' "$(op_id 1)" "$(op_id 2)" "$(op_id 3)" "$(op_id 4)")" ]
    [ "$(bundle_of "$bundle" | jq -c '.overlays["~demo"].tail')" = '{}' ]
    [ "$(bundle_of "$bundle" | jq -r .version)" = "$(report '.attempts[-1].bundle.version')" ]
}

@test "an op the fold quarantines (design:D106): the run continues; pushed; the watermark moves past it; the bundle lists it with a reason" {
    c10_clone w
    add_ops "$T/w" q6.jsonl "$OPS_B"
    git -C "$T/w" add -A
    git -C "$T/w" commit -q --no-verify -m "an op with a non-boolean done"
    git -C "$T/w" push -q origin HEAD:refs/heads/main
    fold_push "$T/w"
    echo "$output"
    [ "$status" -eq 0 ]
    [ "$(report .result)" = pushed ]
    [ "$(report '.attempts | length')" -eq 1 ]
    [ "$(report '.attempts[0].push')" = pushed ]
    [ "$(report '.attempts[0].committed')" = true ]
    # fold-ran passes: the watermark counts the quarantined line too (2 for device A, 1 for B).
    [ "$(report '.attempts[0].foldRan.opLines')" -eq 3 ]
    [ "$(report '.attempts[0].foldRan.watermark')" -eq 3 ]
    [ "$(report '.attempts[0].applyOps.applied')" -eq 2 ]
    [ "$(report '.attempts[0].applyOps.quarantined')" -eq 1 ]
    # The bundle: the good ops are clock entries; the bad one is held under quarantine.ops.
    bundle=$(remote_sha bundle)
    [ "$(git -C "$ORIGIN" rev-list --count "$bundle")" -eq 1 ]
    [ "$(clock_ops "$bundle")" = "$(printf '%s\n' "$(op_id 1)" "$(op_id 2)")" ]
    [ "$(bundle_of "$bundle" | jq -r '.overlays["~demo"].quarantine.ops | keys[]')" = "$(op_id 6)" ]
    [ "$(bundle_of "$bundle" | jq -r --arg id "$(op_id 6)" \
        '.overlays["~demo"].quarantine.ops[$id].reason')" = bad-value ]
}

@test "race, fetch first: a push lands during --pause; rejected, reset to it, folded again and pushed; its op is in the bundle" {
    c10_clone w
    c10_clone x
    fold_push_bg "$T/w" "$T/w.log" --pause 5
    wait_for_pause "$FP_PID" "$T/w.log"
    add_ops "$T/x" c5.jsonl "$OPS_C"
    other=$(commit_push "$T/x" "an op from device C")
    fold_push_wait
    cat "$T/w.log"
    [ "$FP_STATUS" -eq 0 ]
    [ "$(report .result)" = pushed ]
    # The first attempt was rejected as a race, the second pushed.
    [ "$(report '.attempts | length')" -eq 2 ]
    rejected=$(report '.attempts[0].push.rejected')
    [[ $rejected == "fetch first" || $rejected == non-fast-forward ]]
    # The reset went to the other clone's commit (recorded on the rejected or the next attempt).
    [ "$(jq -r --arg o "$other" '[.attempts[0].resetTo, .attempts[1].resetTo] | index($o) != null' \
        "$REPORT")" = true ]
    [ "$(report '.attempts[1].head')" = "$other" ]
    [ "$(report '.attempts[1].push')" = pushed ]
    # fold-ran on every attempt: 2 lines, then 3 after the reset.
    [ "$(report '.attempts[0].foldRan.opLines')" -eq 2 ]
    [ "$(report '.attempts[0].foldRan.watermark')" -eq 2 ]
    [ "$(report '.attempts[1].foldRan.opLines')" -eq 3 ]
    [ "$(report '.attempts[1].foldRan.watermark')" -eq 3 ]
    # Origin keeps the other clone's commit, and the bundle has its op.
    main=$(remote_sha main)
    git -C "$ORIGIN" merge-base --is-ancestor "$other" "$main"
    [ "$(report .main)" = "$main" ]
    bundle=$(remote_sha bundle)
    [ "$(git -C "$ORIGIN" rev-list --count "$bundle")" -eq 1 ]
    [ "$(clock_ops "$bundle")" = "$(printf '%s\n' "$(op_id 1)" "$(op_id 2)" "$(op_id 5)")" ]
}

@test "non-fast-forward from a stale checkout: origin moved on with ops and a fold; rejected, then converges" {
    c10_clone w # stays at the seed
    c10_clone x
    fold_push "$T/x"
    [ "$status" -eq 0 ]
    add_ops "$T/x" a3.jsonl "$OPS_A"
    commit_push "$T/x" "one more op" >/dev/null
    fold_push "$T/x"
    [ "$status" -eq 0 ]
    [ "$(report .result)" = pushed ]
    tip=$(remote_sha main)
    # The stale checkout has origin's objects but is still at the seed: non-fast-forward.
    git -C "$T/w" fetch -q origin
    fold_push "$T/w"
    echo "$output"
    [ "$status" -eq 0 ]
    result=$(report .result)
    [[ $result == pushed || $result == nothing-to-fold ]]
    [ "$(report '.attempts[0].head')" = "$SEED" ]
    [ "$(report '.attempts[0].push.rejected')" = non-fast-forward ]
    [ "$(report '.attempts | length')" -ge 2 ]
    [ "$(report '.attempts[-1].head')" = "$tip" ]
    [ "$(report '.attempts[-1].foldRan.opLines')" -eq 3 ]
    [ "$(report '.attempts[-1].foldRan.watermark')" -eq 3 ]
    # Origin's main kept everything; its bundle has every op.
    git -C "$ORIGIN" merge-base --is-ancestor "$tip" "$(remote_sha main)"
    bundle=$(remote_sha bundle)
    [ "$(git -C "$ORIGIN" rev-list --count "$bundle")" -eq 1 ]
    [ "$(clock_ops "$bundle")" = "$(printf '%s\n' "$(op_id 1)" "$(op_id 2)" "$(op_id 3)")" ]
}

@test "an authored file that fails validation: exit 1, failed with a reason, nothing pushed" {
    c10_clone w
    trip="$T/w/~demo/trips/2026-11-harbor-visit.json"
    jq '.["2026-11-harbor-visit"].start = "not-a-date"' "$trip" >"$T/trip.json"
    cp "$T/trip.json" "$trip"
    git -C "$T/w" commit -q --no-verify -am "a trip whose start is not a date"
    before=$(remote_refs)
    fold_push "$T/w"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(report .result)" = failed ]
    [ -n "$(report '.reason // empty')" ]
    [ "$(remote_refs)" = "$before" ]
    [ -z "$(remote_sha bundle)" ]
}

@test "fold-ran mismatch (an apply-ops that writes nothing): exit 1, failed, the FAIL line, nothing pushed" {
    export C10_REAL_CLI="$CLI"
    FOLD_CLI="$C10/fake-apply-ops.mjs"
    c10_clone w
    before=$(remote_refs)
    fold_push "$T/w"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(report .result)" = failed ]
    [ "$(report '.attempts[0].foldRan.opLines')" -eq 2 ]
    [ "$(report '.attempts[0].foldRan.watermark')" -eq 0 ]
    [[ $output == *"fold-ran: run local attempt 1: op_lines=2 watermark=0 FAIL"* ]]
    [ "$(remote_refs)" = "$before" ]
}

@test "a rejection that is not a race (origin's pre-receive hook declines the push): exit 1, rejected other, no retry" {
    c10_clone w
    # The lease is read right before each push (C10-07 step 9), so a stale lease can't be staged
    # from outside; the origin declines the push for another reason instead.
    printf '#!/usr/bin/env bash\necho "c10 hook: pushes are closed" >&2\nexit 1\n' \
        >"$ORIGIN/hooks/pre-receive"
    chmod +x "$ORIGIN/hooks/pre-receive"
    fold_push "$T/w"
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(report .result)" = failed ]
    [ -n "$(report '.reason // empty')" ]
    [ "$(report '.attempts | length')" -eq 1 ]
    [ "$(report '.attempts[0].push.rejected')" = other ]
    [[ $(report '.attempts[0].push.message') == *"pushes are closed"* ]]
    # The atomic push moved neither ref.
    [ "$(remote_sha main)" = "$SEED" ]
    [ -z "$(remote_sha bundle)" ]
}

@test "--attempts 1 with a race rejection: exit 1, failed, the reason names the cap" {
    c10_clone w # stays at the seed
    c10_clone x
    add_ops "$T/x" b4.jsonl "$OPS_B"
    other=$(commit_push "$T/x" "an op from device B")
    fold_push "$T/w" --attempts 1
    echo "$output"
    [ "$status" -eq 1 ]
    [ "$(report .result)" = failed ]
    [ "$(report '.attempts | length')" -eq 1 ]
    rejected=$(report '.attempts[0].push.rejected')
    [[ $rejected == "fetch first" || $rejected == non-fast-forward ]]
    reason=$(report '.reason // empty' | tr '[:upper:]' '[:lower:]')
    [[ $reason == *cap* || $reason == *attempts* ]]
    [ "$(remote_sha main)" = "$other" ]
    [ -z "$(remote_sha bundle)" ]
}

@test "usage: no --cli is exit 2" {
    c10_clone w
    cd "$T/w"
    run bash "$FOLD_PUSH" --schema-dir "$SCHEMA" --report "$T/report.json"
    [ "$status" -eq 2 ]
    [ -z "$(remote_sha bundle)" ]
    [ "$(remote_sha main)" = "$SEED" ]
}

@test "usage: an unknown option is exit 2" {
    c10_clone w
    cd "$T/w"
    run bash "$FOLD_PUSH" --cli "$CLI" --no-such-option
    [ "$status" -eq 2 ]
    [ "$(remote_sha main)" = "$SEED" ]
}
