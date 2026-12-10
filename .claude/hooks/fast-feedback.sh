#!/usr/bin/env bash
# PostToolUse(Edit|Write) hook (BUILD 7.2): format and lint the file just edited, so problems
# surface at once rather than at commit time.
#
# It acts only on a file inside a git repo with this repo's tooling at its toplevel (a
# package.json and node_modules/.bin/prettier); anything else is left alone. There it runs
# prettier --write, then eslint (ts, tsx, js, mjs, cjs) or stylelint (css), and
# `trip validate --file` on data files (json, yaml) once node_modules/.bin/trip exists, except
# trip-drive journey files (tests/e2e/journeys/, tests/e2e/fixtures/journeys/).
# Diagnostics go to Claude through additionalContext; a clean run prints nothing.
#
# Content that lints clean is recorded in the lint-clean cache (scripts/gates/lint-cache.sh),
# so pre-commit's lint (scripts/gates/lint-staged-cached) skips it.
#
# Malformed stdin is reported on stderr with exit 2 (shown to Claude; the edit stands).

set -uo pipefail

NAME=fast-feedback
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/gates/lint-cache.sh
source "$HERE/../../scripts/gates/lint-cache.sh"

complain() {
    printf '[guard:%s] %s\n' "$NAME" "$1" >&2
    exit 2
}

input=$(cat)
jq -e 'type == "object"' >/dev/null 2>&1 <<<"$input" || complain "stdin is not a JSON object"
jq -e '.tool_input.file_path | type == "string" and length > 0' >/dev/null <<<"$input" ||
    complain "stdin has no string tool_input.file_path"

file=$(jq -r .tool_input.file_path <<<"$input")
if [[ $file != /* ]]; then
    cwd=$(jq -r '.cwd // empty' <<<"$input")
    file="${cwd:-$PWD}/$file"
fi
[[ -f $file ]] || exit 0

top=$(git -C "$(dirname "$file")" rev-parse --show-toplevel 2>/dev/null) || exit 0
bin="$top/node_modules/.bin"
[[ -f $top/package.json && -x $bin/prettier ]] || exit 0
cd "$top" || exit 0
path_in_repo=$(realpath --relative-to="$top" -- "$file")

report=''
note() { # note <tool> <output>
    report+="--- $1 ---"$'\n'"$2"$'\n'
}

out=$("$bin/prettier" --write --ignore-unknown --log-level warn -- "$path_in_repo" 2>&1) || note prettier "$out"

linted=0 lint_ok=1
case $path_in_repo in
    *.ts | *.tsx | *.js | *.mjs | *.cjs)
        linted=1
        out=$("$bin/eslint" --max-warnings 0 --no-warn-ignored -- "$path_in_repo" 2>&1) ||
            { lint_ok=0; note eslint "$out"; }
        ;;
    *.css)
        if [[ -x $bin/stylelint ]]; then
            linted=1
            out=$("$bin/stylelint" --max-warnings 0 -- "$path_in_repo" 2>&1) ||
                { lint_ok=0; note stylelint "$out"; }
        fi
        ;;
esac

case $path_in_repo in
    # trip-drive journey files are YAML but not trip data (C12): not validated.
    tests/e2e/journeys/* | tests/e2e/fixtures/journeys/*) ;;
    *.json | *.yaml | *.yml)
        if [[ -x $bin/trip ]]; then
            out=$("$bin/trip" validate --file "$file" 2>&1) || note 'trip validate' "$out"
        fi
        ;;
esac

if ((linted && lint_ok)); then
    blob=$(git hash-object -- "$path_in_repo" 2>/dev/null) && cache=$(lint_cache_file "$top") &&
        lint_cache_add "$cache" "$(lint_cache_key "$top" "$path_in_repo" "$blob")"
fi

[[ -z $report ]] && exit 0
jq -cn --arg c "[guard:$NAME] $path_in_repo has problems:"$'\n'"$report" \
    '{hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $c}}'
exit 0
