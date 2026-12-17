#!/usr/bin/env bats
# scripts/e2e/broker-suite (C21-06, C21-07): finds or installs Mosquitto and toxiproxy 2.13.0,
# builds the suite bundle from a tree when asked, then runs the driver. No network and no real
# installs: curl, sudo, apt-get, sha256sum, uname, node, toxiproxy-server and mosquitto are
# recording stubs, and PATH is cut down to the stubs plus a few real tools so a machine's own
# mosquitto or toxiproxy is never found.
#
# The CLI contract these cases assume (the implementer builds to it):
#   broker-suite [--cli <trip>] [--suite-bundle <file> | --tree <root>] [--schema-dir <dir>]
#                [--result <file>]
#   - Mosquitto: $MOSQUITTO_BIN, else `command -v mosquitto`, else $MOSQUITTO_FALLBACK (default
#     /usr/sbin/mosquitto) if executable, else `sudo -n apt-get update -q && sudo -n apt-get
#     install -y --no-install-recommends mosquitto`, then look again (PATH, then the fallback);
#     none: exit 1 naming mosquitto.
#   - toxiproxy: $TOXIPROXY_SERVER, else `command -v toxiproxy-server` whose `--version` prints
#     `toxiproxy-server version 2.13.0`, else the cached copy at
#     ${XDG_CACHE_HOME:-$HOME/.cache}/trip-e2e/toxiproxy-2.13.0/toxiproxy-server, else
#     `curl -fsSL -o <that path> https://github.com/Shopify/toxiproxy/releases/download/v2.13.0/
#     toxiproxy-server-linux-amd64` (or curl's stdout redirected there), checked with `sha256sum
#     <file>` (or `sha256sum -c`) against bf529e8b…83de89; a mismatch deletes the file, exit 1.
#     Then chmod +x. Platform from `uname -s`/`uname -m` (Linux/x86_64 only).
#   - --tree <root>: `node <root>/packages/cli/scripts/bundle.mjs --entry e2e/broker/main.ts
#     --outfile <scratch file>`; that file is the bundle. --suite-bundle <file> is used as is.
#   - Then `node <bundle> --cli <trip> --mosquitto <bin> --toxiproxy <bin> [--schema-dir <dir>]
#     --result <file>`; broker-suite exits with that status. --schema-dir is the one given, else
#     <root>/schema with --tree, else none.

bats_require_minimum_version 1.5.0

ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
GOOD_SHA=bf529e8bb9a05cd293f45a3f1d0aa66ff9469680dcdca7e0ebeae21f1b83de89
TOXI_URL=https://github.com/Shopify/toxiproxy/releases/download/v2.13.0/toxiproxy-server-linux-amd64

setup() {
    T=$BATS_TEST_TMPDIR
    unset MOSQUITTO_BIN TOXIPROXY_SERVER
    export HOME="$T/home" XDG_CACHE_HOME="$T/cache" LC_ALL=C
    export MOSQUITTO_FALLBACK="$T/no-such/mosquitto"
    mkdir -p "$HOME" "$XDG_CACHE_HOME"
    CACHED="$XDG_CACHE_HOME/trip-e2e/toxiproxy-2.13.0/toxiproxy-server"
    CALLS="$T/calls"
    export CALLS

    # Real tools the script may need, and nothing else from the machine's PATH.
    SYS="$T/sys"
    mkdir -p "$SYS"
    local t p
    for t in bash env cat chmod cp mv rm ln mkdir mktemp dirname basename readlink realpath awk \
        sed grep head tail tr cut wc sort printf sleep test jq; do
        p=$(command -v "$t") && [[ $p == /* ]] && ln -sf "$p" "$SYS/$t"
    done

    STUBS="$T/stubs"
    INSTALLED="$T/installed"
    mkdir -p "$STUBS" "$INSTALLED"
    export PATH="$STUBS:$INSTALLED:$SYS" INSTALLED

    stub uname <<'STUB'
case ${1:-} in -m) echo x86_64 ;; *) echo Linux ;; esac
STUB
    # curl: records its arguments; writes a toxiproxy-server stand-in to -o/--output, else stdout.
    stub curl <<'STUB'
echo "curl $*" >>"$CALLS"
body='#!/usr/bin/env bash
echo "toxiproxy-server version 2.13.0"'
out=
while (($#)); do
    case $1 in -o | --output) out=$2; shift ;; esac
    shift
done
if [[ -n $out ]]; then printf '%s\n' "$body" >"$out"; else printf '%s\n' "$body"; fi
STUB
    # sha256sum: answers $SHA_STUB for any file, in both the plain and the -c forms.
    export SHA_STUB=$GOOD_SHA
    stub sha256sum <<'STUB'
echo "sha256sum $*" >>"$CALLS"
if [[ ${1:-} == -c || ${1:-} == --check ]]; then
    rc=0
    while read -r h f; do
        f=${f#\*}
        if [[ $h == "$SHA_STUB" ]]; then echo "$f: OK"; else echo "$f: FAILED"; rc=1; fi
    done < <(if [[ -n ${2:-} && ${2:-} != - ]]; then cat "$2"; else cat; fi)
    exit $rc
fi
for f in "$@"; do [[ $f == -* ]] || echo "$SHA_STUB  $f"; done
STUB
    # sudo -n <cmd…>: records, then runs the command (the apt-get stub).
    stub sudo <<'STUB'
echo "sudo $*" >>"$CALLS"
[[ ${1:-} == -n ]] && shift
exec "$@"
STUB
    # apt-get: records; `install … mosquitto` puts a mosquitto on PATH (in $INSTALLED).
    stub apt-get <<'STUB'
echo "apt-get $*" >>"$CALLS"
if [[ ${1:-} == install && " $* " == *" mosquitto "* ]]; then
    printf '#!/usr/bin/env bash\necho installed-mosquitto\n' >"$INSTALLED/mosquitto"
    chmod +x "$INSTALLED/mosquitto"
fi
exit 0
STUB
    # node: records every call (one line, tab-joined args); the bundle.mjs call writes its
    # --outfile; any other call is the driver: it writes --result and exits $DRIVER_EXIT.
    stub node <<'STUB'
(IFS=$'\t'; echo "node	$*") >>"$CALLS"
flag= out= result=
for a in "$@"; do
    case $flag in --outfile) out=$a ;; --result) result=$a ;; esac
    flag=$a
done
if [[ ${1:-} == */bundle.mjs ]]; then
    [[ -n $out ]] && printf '// built suite bundle\n' >"$out"
    exit 0
fi
[[ -n $result ]] && printf '{"result": "stub"}\n' >"$result"
exit "${DRIVER_EXIT:-0}"
STUB

    BUNDLE="$T/broker-suite.mjs"
    printf '// a suite bundle stand-in\n' >"$BUNDLE"
    TRIP="$T/trip.mjs"
    printf '// a CLI stand-in\n' >"$TRIP"
}

# stub <name>: an executable stub in $STUBS, its body from stdin.
stub() {
    { echo '#!/usr/bin/env bash'; cat; } >"$STUBS/$1"
    chmod +x "$STUBS/$1"
}

# A mosquitto on PATH, and a toxiproxy-server on PATH reporting version $1.
mosquitto_on_path() {
    stub mosquitto <<<'echo path-mosquitto'
}
toxiproxy_on_path() {
    stub toxiproxy-server <<STUB
echo "toxiproxy-server version $1"
STUB
}

# driver_call: the driver's node call (the one not running bundle.mjs), tab-separated.
driver_call() { grep -P '^node\t' "$CALLS" | grep -v 'bundle\.mjs' | tail -n 1; }
# driver_arg <flag>: the value the driver got for <flag>.
driver_arg() {
    local flag= a
    while IFS= read -r a; do
        [[ $flag == "$1" ]] && { printf '%s\n' "$a"; return 0; }
        flag=$a
    done < <(driver_call | tr '\t' '\n')
}

run_suite() {
    run "$BASH" "$ROOT/scripts/e2e/broker-suite" --cli "$TRIP" "$@" --result "$T/broker.json"
    echo "$output"
}

@test "a toxiproxy-server 2.13.0 on PATH is used as is: no download" {
    mosquitto_on_path
    toxiproxy_on_path 2.13.0
    run_suite --suite-bundle "$BUNDLE"
    [ "$status" -eq 0 ]
    ! grep -q '^curl ' "$CALLS"
    [ "$(driver_arg --toxiproxy)" = "$STUBS/toxiproxy-server" ]
    [ ! -e "$CACHED" ]
}

@test "a toxiproxy-server of another version on PATH is not used: 2.13.0 is downloaded, verified and made executable" {
    mosquitto_on_path
    toxiproxy_on_path 2.12.0
    run_suite --suite-bundle "$BUNDLE"
    [ "$status" -eq 0 ]
    grep -qF "$TOXI_URL" "$CALLS"
    grep -q '^curl .*-f' "$CALLS"
    grep -q '^sha256sum ' "$CALLS"
    [ -x "$CACHED" ]
    [ "$(driver_arg --toxiproxy)" = "$CACHED" ]
}

@test "a download whose sha256 does not match is deleted, the driver does not run, and the exit is 1" {
    mosquitto_on_path
    export SHA_STUB=0000000000000000000000000000000000000000000000000000000000000000
    run_suite --suite-bundle "$BUNDLE"
    [ "$status" -eq 1 ]
    grep -qF "$TOXI_URL" "$CALLS"
    [ ! -e "$CACHED" ]
    [ -z "$(driver_call)" ]
}

@test "a cached verified toxiproxy-server 2.13.0 is reused: no download" {
    mosquitto_on_path
    mkdir -p "$(dirname "$CACHED")"
    printf '#!/usr/bin/env bash\necho "toxiproxy-server version 2.13.0"\n' >"$CACHED"
    chmod +x "$CACHED"
    run_suite --suite-bundle "$BUNDLE"
    [ "$status" -eq 0 ]
    ! grep -q '^curl ' "$CALLS"
    [ "$(driver_arg --toxiproxy)" = "$CACHED" ]
}

@test "a mosquitto on PATH is used: apt is not called" {
    mosquitto_on_path
    toxiproxy_on_path 2.13.0
    run_suite --suite-bundle "$BUNDLE"
    [ "$status" -eq 0 ]
    ! grep -q '^sudo \|^apt-get ' "$CALLS"
    [ "$(driver_arg --mosquitto)" = "$STUBS/mosquitto" ]
}

@test "no mosquitto anywhere: sudo -n apt-get install -y --no-install-recommends mosquitto, then the installed one is used" {
    toxiproxy_on_path 2.13.0
    run_suite --suite-bundle "$BUNDLE"
    [ "$status" -eq 0 ]
    grep -q '^sudo -n apt-get update' "$CALLS"
    grep -q '^sudo -n apt-get install -y --no-install-recommends mosquitto$' "$CALLS"
    [ "$(driver_arg --mosquitto)" = "$INSTALLED/mosquitto" ]
}

@test "--tree <root>: the suite bundle is built with bundle.mjs --entry e2e/broker/main.ts, and the driver runs that bundle" {
    mosquitto_on_path
    toxiproxy_on_path 2.13.0
    TREE="$T/tree"
    mkdir -p "$TREE/packages/cli/scripts"
    printf '// bundle.mjs stand-in\n' >"$TREE/packages/cli/scripts/bundle.mjs"
    run_suite --tree "$TREE"
    [ "$status" -eq 0 ]
    build=$(grep -P '^node\t' "$CALLS" | grep 'bundle\.mjs')
    [ -n "$build" ]
    [[ $build == "node	$TREE/packages/cli/scripts/bundle.mjs	"* ]]
    [[ $build == *"	--entry	e2e/broker/main.ts"* ]]
    outfile=$(tr '\t' '\n' <<<"$build" | grep -A1 -x -- --outfile | tail -n 1)
    [ -n "$outfile" ]
    [ "$(driver_call | cut -f2)" = "$outfile" ]
}

@test "the driver gets --cli, --mosquitto, --toxiproxy and --result, and broker-suite exits with its status" {
    mosquitto_on_path
    toxiproxy_on_path 2.13.0
    export DRIVER_EXIT=3
    run_suite --suite-bundle "$BUNDLE"
    [ "$status" -eq 3 ]
    [ "$(driver_call | cut -f2)" = "$BUNDLE" ]
    [ "$(driver_arg --cli)" = "$TRIP" ]
    [ "$(driver_arg --result)" = "$T/broker.json" ]
    [ -n "$(driver_arg --mosquitto)" ]
    [ -n "$(driver_arg --toxiproxy)" ]
}

@test "--schema-dir <dir> is handed to the driver (C21 F5)" {
    mosquitto_on_path
    toxiproxy_on_path 2.13.0
    run_suite --suite-bundle "$BUNDLE" --schema-dir "$T/schema"
    [ "$status" -eq 0 ]
    [ "$(driver_arg --schema-dir)" = "$T/schema" ]
}

@test "--tree <root> without --schema-dir hands the driver <root>/schema; --suite-bundle alone hands none (C21 F5)" {
    mosquitto_on_path
    toxiproxy_on_path 2.13.0
    TREE="$T/tree"
    mkdir -p "$TREE/packages/cli/scripts"
    printf '// bundle.mjs stand-in\n' >"$TREE/packages/cli/scripts/bundle.mjs"
    run_suite --tree "$TREE"
    [ "$status" -eq 0 ]
    [ "$(driver_arg --schema-dir)" = "$TREE/schema" ]
    : >"$CALLS"
    run_suite --suite-bundle "$BUNDLE"
    [ "$status" -eq 0 ]
    ! driver_call | tr '\t' '\n' | grep -qx -- --schema-dir
}

@test "a green driver is exit 0" {
    mosquitto_on_path
    toxiproxy_on_path 2.13.0
    run_suite --suite-bundle "$BUNDLE"
    [ "$status" -eq 0 ]
    [ "$(jq -r .result "$T/broker.json")" = stub ]
}
