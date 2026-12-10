# r3-converged.jq: race-test's `r3-converged` predicate (issue #15), run as
#   jq -e --slurpfile r1 <r1.json> -f r3-converged.jq <r3.json>
# on fold-push reports. $r1 is R1's report slurped ([] when it is missing: then only (a) passes).
# R3 converged when EITHER
#   (a) its first push was rejected as non-fast-forward (R1's fold commit sits on c3), it reset,
#       and it then pushed or found nothing to fold; OR
#   (b) it folded in the same second as R1's last attempt, so its fold commit was byte-identical to
#       R1's pushed one, and it finished nothing-to-fold on its one attempt, at R1's main.
($r1[0] // {}) as $one
| ((.attempts | length) >= 2
    and (.attempts[0].push | type == "object" and .rejected == "non-fast-forward")
    and ([.attempts[].resetTo // empty] | length) > 0
    and (.result == "pushed" or .result == "nothing-to-fold"))
  or ((.attempts | length) == 1
    and .result == "nothing-to-fold"
    and .attempts[0].committed == true
    and .attempts[0].push == "nothing-to-fold"
    and .main != null
    and .main == $one.main
    and $one.result == "pushed")
