# shellcheck shell=bash
# approval-lib.sh: the approval gate's shared functions (BUILD 6.1). Sourced, never executed, by
# scripts/gates/end-states, scripts/gates/approval-check and scripts/approve, so all three compute
# protected items, end states and record lookups the same way. bash + jq; git plumbing only, full
# oids, -z where paths are output; LC_ALL=C for all sorting and matching.
#
# Return codes used throughout (a message goes to stderr first):
#   0 ok · 1 "none" (where noted) · 3 mismatch · 4 undetermined · 5 error
#
# Setup
#   al_init                      create the per-run temp dir $AL_TMP (caches) and an EXIT trap
#                                that removes it. Call once, in the top-level shell.
#   al_is_zero <sha>             true when <sha> is all zeros (a missing old or new side).
#   al_reason <rc>               prints no-record (1), mismatch (3), undetermined (4), else error.
#   al_worst <reason>...         prints the reason that wins: the first present of behind, error,
#                                mismatch, undetermined, no-record, pass, revert.
#
# Protected items and end states
#   al_patterns <rev>...         prints the union (sorted, unique) of the protected-path patterns
#                                in scripts/gates/protected-paths of each <rev> (zeros skipped;
#                                each line trimmed of surrounding whitespace). rc 3 when any <rev>
#                                holds something other than a regular file there (a symlink, a
#                                submodule, a directory): refused outright, like a symlink under a
#                                protected path. rc 5 when no <rev> holds the file: fail closed.
#   al_states <rev> <patterns-file>
#                                prints a JSON object {item: state} of every protected item at
#                                <rev>: path items "path:<p>" -> "<mode> <blob oid>" for paths
#                                matching the patterns, plus element items (al_elements). rc 3 for
#                                a symlink or submodule under a protected path (or at a directory
#                                a pattern names), or a protected path that isn't valid UTF-8;
#                                rc 4 for cairn trouble; rc 5 when <rev> isn't a commit. Cached
#                                per commit and patterns file within the run. AL_SKIP_ELEMENTS=1
#                                leaves element items out (CI's fallback when cairn fails); the
#                                .gvp shape check (al_gvp_shape, rc 3) still runs.
#   al_gvp_shape <rev>           prints the oid of <rev>'s top-level .gvp tree. rc 1 when the tree
#                                has no .gvp entry; rc 3 when .gvp isn't a directory (a symlink, a
#                                submodule or a file) or holds a symlink or submodule anywhere
#                                below it. No cairn call.
#   al_elements <rev>            prints {item: state} for <rev>'s .gvp/ elements ({} when the
#                                tree has no top-level .gvp entry: no cairn call). rc 3 as
#                                al_gvp_shape (checked first, before cairn).
#                                rc 4 on a missing cairn, a version other than the pin, a failing export or
#                                an export of the wrong shape. The pin is read from the first of
#                                $AL_PIN_REVS (default: <rev>) holding scripts/gates/cairn-version.
#                                Cached per .gvp tree oid within the run. Also leaves
#                                $AL_TMP/gvp-<.gvp tree oid>.pairs: alternating lines of item
#                                (a JSON string) and its canonical JSON (approve's display).
#   al_changed <old> <new> [<patterns-file>]
#                                prints a JSON array [{item, old, new}], sorted by item, of the
#                                items whose state differs; <old> may be all zeros (every old
#                                state absent). Without a patterns file, the union of both trees'
#                                lists is used. AL_PIN_REVS defaults to "<new> <old>".
#                                Same return codes as al_patterns and al_states.
#
# Base resolution
#   al_main_ref                  prints refs/heads/main if it exists, else refs/remotes/origin/main;
#                                rc 5 when neither exists.
#   al_base <rev>                prints the merge-base of <rev> and al_main_ref; rc 5 when none.
#
# Records (refs/approvals/<branch> -> a commit whose tree holds record.json)
#   al_chain <branch>            prints the reland chain, newest first, one name per line:
#                                b-r<k>, b-r<k-1>, ..., b-r1, b (just <branch> if no -r<k>).
#   al_record_read <name>        prints the record JSON (compact) at refs/approvals/<name>, that
#                                exact ref (never a branch or tag rev-parse would guess). rc 1
#                                when the ref doesn't exist; rc 4 when it can't be read (not a
#                                commit, no record.json blob, invalid JSON, wrong shape).
#   al_record_lookup <branch>    prints the record <branch>'s chain yields: the first ref that
#                                exists and whose .branch equals its own name (others are
#                                ignored). rc 1 when there is none; rc 4 on an unreadable ref.
#   al_uncovered <record-file> <changes-file>
#                                prints a JSON array of the items in the changes (as from
#                                al_changed) whose new state the record doesn't list exactly.

export LC_ALL=C

AL_ZERO=0000000000000000000000000000000000000000
AL_PATTERNS_PATH=scripts/gates/protected-paths
AL_PIN_PATH=scripts/gates/cairn-version

al_init() {
    AL_TMP=$(mktemp -d) || {
        echo "approval: can't create a temp dir" >&2
        return 5
    }
    # shellcheck disable=SC2064
    trap "rm -rf '$AL_TMP'" EXIT
}

al_is_zero() {
    [[ $1 =~ ^0+$ ]]
}

al_reason() {
    case $1 in
        1) echo no-record ;;
        3) echo mismatch ;;
        4) echo undetermined ;;
        *) echo error ;;
    esac
}

al_worst() {
    local r
    for r in behind error mismatch undetermined no-record pass revert; do
        if [[ " $* " == *" $r "* ]]; then
            echo "$r"
            return 0
        fi
    done
    echo error
}

# al_glob_match <pattern>: the anchored bash match expression (ERE) for one protected-path glob.
al_glob_match() {
    local p=$1 out='' c i
    for ((i = 0; i < ${#p}; i++)); do
        c=${p:i:1}
        if [[ $c == '*' && ${p:i+1:1} == '*' ]]; then
            out+='.*'
            i=$((i + 1))
        elif [[ $c == '*' ]]; then
            out+='[^/]*'
        elif [[ $c == '?' ]]; then
            out+='[^/]'
        elif [[ $c == [A-Za-z0-9/_-] || $c == [![:ascii:]] ]]; then
            out+=$c
        elif [[ $c == '\' || $c == '^' || $c == ']' ]]; then
            out+="\\$c"
        else
            out+="[$c]"
        fi
    done
    printf '%s' "$out"
}

# al_compile <patterns-file>: sets AL_RE (any pattern) and AL_PRE (any pattern's leading
# directory: a symlink or submodule there would hide the protected paths below it).
al_compile() {
    local line re='' pre='' part rest
    while IFS= read -r line; do
        re+="${re:+|}$(al_glob_match "$line")"
        rest=$line part=''
        while [[ $rest == */* ]]; do
            part+="${part:+/}${rest%%/*}"
            rest=${rest#*/}
            pre+="${pre:+|}$(al_glob_match "$part")"
        done
    done <"$1"
    AL_RE="^(${re:-/})\$"
    AL_PRE="^(${pre:-/})\$"
}

# al_list_mode <rev>: the ls-tree mode of $AL_PATTERNS_PATH at <rev> (nothing when it's missing,
# or when its directory isn't a tree there).
al_list_mode() {
    local dir=${AL_PATTERNS_PATH%/*} name=${AL_PATTERNS_PATH##*/} entry
    [[ $(git cat-file -t "$1:$dir" 2>/dev/null) == tree ]] || return 0
    while IFS= read -r -d '' entry; do
        if [[ ${entry#*$'\t'} == "$name" ]]; then
            entry=${entry%%$'\t'*}
            printf '%s\n' "${entry%% *}"
            return 0
        fi
    done < <(git ls-tree -z "$1:$dir")
}

al_patterns() {
    local rev mode line
    local -a revs=()
    for rev in "$@"; do
        al_is_zero "$rev" && continue
        mode=$(al_list_mode "$rev")
        case $mode in
            '') ;;
            100644 | 100755) revs+=("$rev") ;;
            *)
                echo "approval: refused: $AL_PATTERNS_PATH at $rev isn't a regular file (mode $mode)" >&2
                return 3
                ;;
        esac
    done
    if ((${#revs[@]} == 0)); then
        echo "approval: no involved tree holds $AL_PATTERNS_PATH" >&2
        return 5
    fi
    for rev in "${revs[@]}"; do
        git cat-file blob "$rev:$AL_PATTERNS_PATH"
        echo
    done | while IFS= read -r line || [[ -n $line ]]; do
        line=${line%$'\r'}
        line=${line%"${line##*[![:space:]]}"}
        line=${line#"${line%%[![:space:]]*}"}
        [[ -z $line || $line == '#'* ]] && continue
        printf '%s\n' "$line"
    done | sort -u
}

# al_cairn_check: the pinned cairn is callable (checked once per run).
al_cairn_check() {
    local cairn=${APPROVAL_CAIRN:-cairn} rev pin='' got msg=''
    [[ -f $AL_TMP/cairn-ok ]] && return 0
    if [[ -f $AL_TMP/cairn-bad ]]; then
        cat "$AL_TMP/cairn-bad" >&2
        return 4
    fi
    for rev in ${AL_PIN_REVS:-}; do
        al_is_zero "$rev" && continue
        if [[ $(git cat-file -t "$rev:$AL_PIN_PATH" 2>/dev/null) == blob ]]; then
            pin=$(git cat-file blob "$rev:$AL_PIN_PATH" | tr -d '[:space:]')
            break
        fi
    done
    if [[ -z $pin ]]; then
        msg="approval: no tree holds $AL_PIN_PATH (the pinned cairn version)"
    elif ! got=$("$cairn" --version 2>/dev/null); then
        msg="approval: cairn ($cairn) isn't callable"
    elif [[ $got != "$pin" ]]; then
        msg="approval: cairn is at '$got', the pin is '$pin'"
    else
        : >"$AL_TMP/cairn-ok"
        return 0
    fi
    printf '%s\n' "$msg" | tee "$AL_TMP/cairn-bad" >&2
    return 4
}

al_gvp_shape() {
    local rev=$1 entry mode='' gvp
    while IFS= read -r -d '' entry; do
        [[ ${entry#*$'\t'} == .gvp ]] && mode=${entry%% *} gvp=${entry%%$'\t'*} && break
    done < <(git ls-tree -z --full-tree "$rev")
    [[ -n $mode ]] || return 1
    if [[ $mode != 040000 ]]; then
        echo "approval: refused: .gvp at $rev isn't a directory (mode $mode)" >&2
        return 3
    fi
    gvp=${gvp##* }
    if [[ ! -f $AL_TMP/gvp-$gvp.shape ]]; then
        while IFS= read -r -d '' entry; do
            mode=${entry%% *}
            if [[ $mode == 120000 || $mode == 160000 ]]; then
                echo "approval: refused: .gvp/${entry#*$'\t'} is a symlink or submodule ($rev)" >&2
                return 3
            fi
        done < <(git ls-tree -r -z "$gvp")
        : >"$AL_TMP/gvp-$gvp.shape"
    fi
    printf '%s\n' "$gvp"
}

al_elements() {
    local rev=$1 gvp d entry meta path mode oid n=0 item canon rc
    gvp=$(al_gvp_shape "$rev")
    rc=$?
    if ((rc == 1)); then
        echo '{}'
        return 0
    fi
    ((rc == 0)) || return "$rc"
    if [[ -f $AL_TMP/gvp-$gvp.json ]]; then
        cat "$AL_TMP/gvp-$gvp.json"
        return 0
    fi
    AL_PIN_REVS=${AL_PIN_REVS:-$rev} al_cairn_check || return 4
    d=$(mktemp -d -p "$AL_TMP") || return 4
    mkdir -p "$d/tree/.gvp" "$d/h"
    while IFS= read -r -d '' entry; do
        path=${entry#*$'\t'} meta=${entry%%$'\t'*}
        mode=${meta%% *} oid=${meta##* }
        [[ $mode == 100644 || $mode == 100755 ]] || continue
        mkdir -p "$(dirname "$d/tree/.gvp/$path")"
        git cat-file blob "$oid" >"$d/tree/.gvp/$path" || return 4
    done < <(git ls-tree -r -z "$gvp")
    if ! (cd "$d/tree" && "${APPROVAL_CAIRN:-cairn}" export -f json --no-config --no-registry \
        --include-deprecated) >"$d/export.json"; then
        echo "approval: cairn export failed at $rev" >&2
        return 4
    fi
    if ! jq -S -c '.documents[] | select(.source == "@local") | . as $d
        | (((.elements // [])[] | select(._category != "decision")
            | ("gvp:" + $d.documentPath + "#" + (.id | tostring)),
              (del(.refs, .updated_by, .reviewed_by)
                | with_entries(select(.key | startswith("_") | not)))),
          ("gvp:" + $d.documentPath + "#meta"), $d.meta)' \
        "$d/export.json" >"$d/pairs" 2>"$d/err"; then
        echo "approval: the cairn export at $rev isn't the expected shape: $(cat "$d/err")" >&2
        return 4
    fi
    cp "$d/pairs" "$AL_TMP/gvp-$gvp.pairs" || return 4
    while IFS= read -r item && IFS= read -r canon; do
        n=$((n + 1))
        printf '%s\n' "$item" >>"$d/items"
        printf '%s\n' "$canon" >"$d/h/$n"
    done <"$d/pairs"
    if ((n == 0)); then
        echo '{}' >"$AL_TMP/gvp-$gvp.json"
    else
        (cd "$d/h" && seq 1 "$n" | xargs sha256sum) | cut -d' ' -f1 >"$d/sums" || return 4
        paste "$d/items" "$d/sums" |
            jq -R -n -S -c '[inputs | split("\t") | {(.[0] | fromjson): ("sha256:" + .[1])}] | add' \
                >"$AL_TMP/gvp-$gvp.json" || return 4
    fi
    cat "$AL_TMP/gvp-$gvp.json"
}

al_states() {
    local rev=$1 pf=$2 commit cache entry path meta mode oid ef rc
    commit=$(git rev-parse -q --verify "$rev^{commit}") || {
        echo "approval: $rev isn't a commit" >&2
        return 5
    }
    cache="$pf.states/$commit${AL_SKIP_ELEMENTS:+-paths}"
    if [[ -f $cache ]]; then
        cat "$cache"
        return 0
    fi
    al_compile "$pf"
    local -a args=()
    while IFS= read -r -d '' entry; do
        path=${entry#*$'\t'} meta=${entry%%$'\t'*}
        mode=${meta%% *} oid=${meta##* }
        if [[ $mode == 120000 || $mode == 160000 ]]; then
            if [[ $path =~ $AL_RE || $path =~ $AL_PRE ]]; then
                echo "approval: refused: $path is a symlink or submodule under a protected path ($rev)" >&2
                return 3
            fi
            continue
        fi
        [[ $path =~ $AL_RE ]] || continue
        if [[ $path == *[![:ascii:]]* && $(jq -jn --arg p "$path" '$p + "x"') != "${path}x" ]]; then
            echo "approval: refused: a protected path at $rev isn't valid UTF-8" >&2
            return 3
        fi
        args+=("path:$path" "$mode $oid")
    done < <(git ls-tree -r -z --full-tree "$commit")
    ef=$(mktemp -p "$AL_TMP")
    if [[ -n ${AL_SKIP_ELEMENTS:-} ]]; then
        al_gvp_shape "$commit" >/dev/null
        rc=$?
        ((rc == 0 || rc == 1)) || return "$rc"
        echo '{}' >"$ef"
    else
        al_elements "$commit" >"$ef"
        rc=$?
        ((rc == 0)) || return "$rc"
    fi
    mkdir -p "$pf.states"
    jq -n -S -c --slurpfile e "$ef" '$ARGS.positional as $a
        | ([range(0; $a | length; 2) as $i | {($a[$i]): $a[$i + 1]}] | add // {}) + $e[0]' \
        --args "${args[@]}" >"$cache" || return 5
    cat "$cache"
}

al_changed() {
    local old=$1 new=$2 pf=${3:-} of nf rc
    local AL_PIN_REVS=${AL_PIN_REVS:-"$new $old"}
    if [[ -z $pf ]]; then
        pf=$(mktemp -p "$AL_TMP")
        al_patterns "$old" "$new" >"$pf" || return $?
    fi
    of=$(mktemp -p "$AL_TMP")
    nf=$(mktemp -p "$AL_TMP")
    if al_is_zero "$old"; then
        echo '{}' >"$of"
    else
        al_states "$old" "$pf" >"$of"
        rc=$?
        ((rc == 0)) || return "$rc"
    fi
    al_states "$new" "$pf" >"$nf"
    rc=$?
    ((rc == 0)) || return "$rc"
    jq -n -S -c --slurpfile o "$of" --slurpfile n "$nf" '$o[0] as $o | $n[0] as $n
        | [($o + $n) | keys[] | {item: ., old: ($o[.] // "absent"), new: ($n[.] // "absent")}
           | select(.old != .new)]'
}

al_main_ref() {
    local r
    for r in refs/heads/main refs/remotes/origin/main; do
        if git rev-parse -q --verify "$r^{commit}" >/dev/null; then
            echo "$r"
            return 0
        fi
    done
    echo "approval: neither refs/heads/main nor refs/remotes/origin/main exists" >&2
    return 5
}

al_base() {
    local main
    main=$(al_main_ref) || return 5
    git merge-base "$1" "$main" || {
        echo "approval: $1 has no merge-base with $main" >&2
        return 5
    }
}

al_chain() {
    local b=$1 base k
    printf '%s\n' "$b"
    if [[ $b =~ ^(.+)-r([0-9]+)$ ]]; then
        base=${BASH_REMATCH[1]} k=$((10#${BASH_REMATCH[2]}))
        for ((k = k - 1; k >= 1; k--)); do printf '%s-r%d\n' "$base" "$k"; done
        printf '%s\n' "$base"
    fi
}

al_record_read() {
    local name=$1 oid
    git show-ref --verify -q "refs/approvals/$name" || return 1
    oid=$(git show-ref --verify -s "refs/approvals/$name") || return 4
    if [[ $(git cat-file -t "$oid") != commit ||
        $(git cat-file -t "$oid:record.json" 2>/dev/null) != blob ]]; then
        echo "approval: refs/approvals/$name isn't a commit holding record.json" >&2
        return 4
    fi
    git cat-file blob "$oid:record.json" | jq -c -e '
        if type == "object" and (.branch | type) == "string" and (.shownHead | type) == "string"
            and (.items | type) == "array"
            and all(.items[]; type == "object" and (.item | type) == "string"
                and (.state | type) == "string")
        then . else error("wrong shape") end' 2>/dev/null || {
        echo "approval: refs/approvals/$name holds no valid record.json" >&2
        return 4
    }
}

al_record_lookup() {
    local name entry rc
    while IFS= read -r name; do
        entry=$(al_record_read "$name")
        rc=$?
        ((rc == 1)) && continue
        ((rc == 0)) || return "$rc"
        if [[ $(jq -r .branch <<<"$entry") == "$name" ]]; then
            printf '%s\n' "$entry"
            return 0
        fi
        echo "approval: refs/approvals/$name names another branch; ignored" >&2
    done < <(al_chain "$1")
    return 1
}

al_uncovered() {
    jq -n -c --slurpfile r "$1" --slurpfile c "$2" '$r[0].items as $i
        | [$c[0][] | select(. as $x | $i | any(.item == $x.item and .state == $x.new) | not)
           | .item]'
}
