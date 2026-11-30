# shellcheck shell=bash
# The lint-clean cache (BUILD 7.2): .claude/hooks/fast-feedback.sh records content it linted
# clean, and scripts/gates/lint-staged-cached skips staged files whose content is recorded.
# Sourced, not run.
#
# One key per line: "<blob id> <lint config id> <repo-relative path>". The lint config id hashes
# the repo's eslint and stylelint configs, so changing either one invalidates every entry.
# The file lives in the common git dir, so every worktree of a repo shares it.

LINT_CONFIGS=(eslint.config.js eslint.config.mjs eslint.config.cjs eslint.config.ts
    stylelint.config.js stylelint.config.mjs stylelint.config.cjs)

# lint_cache_file <toplevel>
lint_cache_file() {
    local dir
    dir=$(git -C "$1" rev-parse --path-format=absolute --git-common-dir) || return
    printf '%s/lint-clean-cache\n' "$dir"
}

# lint_config_id <toplevel>
lint_config_id() {
    local f
    for f in "${LINT_CONFIGS[@]}"; do
        if [[ -f "$1/$f" ]]; then
            printf '%s %s\n' "$f" "$(git -C "$1" hash-object --no-filters -- "$1/$f")"
        fi
    done | git -C "$1" hash-object --stdin
}

# lint_cache_key <toplevel> <repo-relative path> <blob id>
lint_cache_key() {
    printf '%s %s %s\n' "$3" "$(lint_config_id "$1")" "$2"
}

# lint_cache_has <cache file> <key>
lint_cache_has() {
    [[ -f "$1" ]] && grep -qxF -- "$2" "$1"
}

# lint_cache_add <cache file> <key>
lint_cache_add() {
    lint_cache_has "$1" "$2" || printf '%s\n' "$2" >>"$1"
}
