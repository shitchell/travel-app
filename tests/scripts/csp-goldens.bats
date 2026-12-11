#!/usr/bin/env bats
# scripts/gates/csp-goldens, the CSP/manifest goldens and the empty-config scan (gate row
# `csp-goldens`; DESIGN 10, 10.1 "Enforced"; design:D87, design:D93; L0 rulings C16-R5, C16-R7,
# C16-R9; residue R4-30, PR6-05).
#
#   csp-goldens                          builds the empty and the example config (production), runs
#                                        --check on each, then --scan on the empty build
#   csp-goldens --check <empty|example> <dist>
#                                        <dist>/index.html's one CSP <meta>, its sha256 source
#                                        written as 'sha256-<boot-script>' and split at "; ", equals
#                                        packages/app/goldens/deploy/<name>.csp.txt;
#                                        <dist>/manifest.webmanifest equals <name>.manifest.json (as
#                                        JSON); and index.html has exactly one inline script whose
#                                        sha256 is the one hash the CSP names
#   csp-goldens --scan <dist>            every http(s)/ws(s) URL host in any file under <dist> is a
#                                        host of the empty config's allowlist, else a finding naming
#                                        the file (relative to <dist>) and the host
# Exit: 0 clean; 1 a finding, a build error or a missing file; 2 bad usage.
#
# The dists here are small crafted ones (no build), so the bites run in milliseconds; the gate's
# checks on real builds are in tests/e2e/deploy-build.spec.ts. The script runs in place (it reads
# the goldens and the deploy code from the repo); nothing here writes outside $BATS_TEST_TMPDIR.

bats_require_minimum_version 1.5.0

# The --scan path loads the app's deploy code through vite, which resolves @trip/core and its
# siblings through their package exports, i.e. their dist. On a clean checkout (CI runs test:bats
# before build) there is none, so build the app's workspace dependencies once, here, when any is
# missing. Before this, local runs passed only on dist left over from earlier builds (C16's red
# main, CI run 48689809882).
setup_file() {
    local root missing=false d
    root=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    for d in "$root"/packages/*/; do
        [[ -f $d/package.json && -n $(jq -r '.scripts.build // empty' "$d/package.json") ]] || continue
        [[ $(basename "$d") == app ]] && continue
        [[ -d $d/dist ]] || missing=true
    done
    if $missing; then
        (cd "$root" && pnpm --filter '@trip/app^...' run build) >&3 2>&1 ||
            { echo "csp-goldens.bats: building the app's dependencies failed" >&3; return 1; }
    fi
}

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    GATE="$ROOT/scripts/gates/csp-goldens"
    GOLDENS="$ROOT/packages/app/goldens/deploy"
    DIST="$BATS_TEST_TMPDIR/dist"
    BOOT="addEventListener('error',function(){},true);"
}

gate() {
    run --separate-stderr "$GATE" "$@"
    echo "status: $status"
    echo "stdout: $output"
    echo "stderr: $stderr"
}

sha256_b64() { node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(process.argv[1], "utf8").digest("base64"))' "$1"; }

# make_dist <name> [boot script text]: a dist that matches the <name> goldens, with the given
# inline script (default $BOOT) and a CSP naming its hash, plus a bundle and config.json that name
# only empty-config allowlist hosts.
make_dist() {
    local name=$1 boot=${2:-$BOOT} hash csp
    hash=$(sha256_b64 "$boot")
    csp=$(sed "s|'sha256-<boot-script>'|'sha256-$hash'|" "$GOLDENS/$name.csp.txt" | paste -sd ';' | sed 's/;/; /g')
    mkdir -p "$DIST/assets"
    cat >"$DIST/index.html" <<EOF
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="$csp" />
    <link rel="manifest" href="manifest.webmanifest" />
    <script>$boot</script>
    <script type="module" crossorigin src="./assets/index-abc123.js"></script>
  </head>
  <body><main id="app"></main></body>
</html>
EOF
    cp "$GOLDENS/$name.manifest.json" "$DIST/manifest.webmanifest"
    printf 'const a="https://api.github.com/repos/";const t="https://tile.openstreetmap.org/{z}/{x}/{y}.png";\n' \
        >"$DIST/assets/index-abc123.js"
    printf '{"v":1,"seeders":{"photon":"https://photon.komoot.io"}}\n' >"$DIST/config.json"
}

# --- the header ---------------------------------------------------------------------------------

@test "header: keeps its Gate/Trigger/Defends/Met when/Out of scope/Cap/Threshold lines" {
    for k in 'Gate: csp-goldens' 'Trigger:' 'Defends against:' 'Met when:' 'Out of scope:' 'Cap:' 'Threshold:'; do
        grep -qE "^# $k" "$GATE"
    done
}

@test "header: is no longer the not-built-yet placeholder" {
    run grep -qF 'not built yet' "$GATE"
    [ "$status" -eq 1 ]
}

# --- usage --------------------------------------------------------------------------------------

@test "usage: an unknown option exits 2" {
    gate --bogus
    [ "$status" -eq 2 ]
}

@test "usage: --check with a config name other than empty or example exits 2" {
    make_dist empty
    gate --check other "$DIST"
    [ "$status" -eq 2 ]
}

@test "usage: --scan with no dist exits 2" {
    gate --scan
    [ "$status" -eq 2 ]
}

# --- --check: goldens and the boot-script hash --------------------------------------------------

@test "--check empty: a dist matching the empty goldens, CSP naming its inline script's hash, passes" {
    make_dist empty
    gate --check empty "$DIST"
    [ "$status" -eq 0 ]
}

@test "--check example: a dist matching the example goldens passes" {
    make_dist example
    gate --check example "$DIST"
    [ "$status" -eq 0 ]
}

@test "--check: a CSP drifted from its golden (an extra connect-src host) fails, naming the host" {
    make_dist empty
    drift=https://drift.example.net
    sed -i "s|connect-src 'self'|connect-src 'self' $drift|" "$DIST/index.html"
    gate --check empty "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"drift.example.net"* ]]
}

@test "--check: the example dist checked against the empty golden fails (goldens are per config)" {
    make_dist example
    gate --check empty "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"relay.example.org"* ]]
}

@test "--check: a manifest drifted from its golden fails, naming manifest.webmanifest" {
    make_dist empty
    node -e '
        const fs = require("node:fs"); const p = process.argv[1];
        const m = JSON.parse(fs.readFileSync(p, "utf8")); m.name = "Drifted"; fs.writeFileSync(p, JSON.stringify(m, null, 2));
    ' "$DIST/manifest.webmanifest"
    gate --check empty "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"manifest.webmanifest"* ]]
}

@test "--check: a CSP hash that isn't the inline script's sha256 fails, naming sha256" {
    make_dist empty
    # The script changes after the CSP was written: the golden still matches (placeholdered), the hash doesn't.
    sed -i "s|<script>$BOOT</script>|<script>$BOOT/*changed*/</script>|" "$DIST/index.html"
    gate --check empty "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"sha256"* ]]
}

@test "--check: two inline scripts fail (the build emits exactly one)" {
    make_dist empty
    sed -i 's|<link rel="manifest"|<script>var x=1;</script>\n    <link rel="manifest"|' "$DIST/index.html"
    gate --check empty "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"inline"* ]]
}

@test "--check: an index.html with no CSP <meta> fails" {
    make_dist empty
    sed -i '/Content-Security-Policy/d' "$DIST/index.html"
    gate --check empty "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"Content-Security-Policy"* ]]
}

@test "--check: a dist with no manifest.webmanifest fails" {
    make_dist empty
    rm "$DIST/manifest.webmanifest"
    gate --check empty "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"manifest.webmanifest"* ]]
}

# --- --scan: the empty-config scan (C16-R9) -----------------------------------------------------

@test "--scan: a dist naming only empty-config allowlist hosts passes" {
    make_dist empty
    gate --scan "$DIST"
    [ "$status" -eq 0 ]
}

@test "--scan bite: a hardcoded https host in an emitted file fails, naming the file and the host" {
    make_dist empty
    printf 'fetch("https://unlisted.example.net/api");\n' >>"$DIST/assets/index-abc123.js"
    gate --scan "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"assets/index-abc123.js"* ]]
    [[ $stderr == *"unlisted.example.net"* ]]
}

@test "--scan bite: a plain http host is caught as well" {
    make_dist empty
    printf '<a href="http://plain.example.net/">x</a>\n' >>"$DIST/index.html"
    gate --scan "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"index.html"* ]]
    [[ $stderr == *"plain.example.net"* ]]
}

@test "--scan bite: a wss host is caught as well" {
    make_dist empty
    printf 'new WebSocket("wss://socket.example.net/mqtt");\n' >"$DIST/assets/relay-x.js"
    gate --scan "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"assets/relay-x.js"* ]]
    [[ $stderr == *"socket.example.net"* ]]
}

@test "--scan bite: a host that only starts with an allowlisted one is not allowed" {
    make_dist empty
    printf 'const u="https://api.github.com.example.net/";\n' >"$DIST/assets/suffix.js"
    gate --scan "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"api.github.com.example.net"* ]]
}

@test "--scan bite: an upper-case scheme is caught as well (C16 SEC-3)" {
    make_dist empty
    printf 'fetch("HTTPS://Upper.Example.net/api");\n' >"$DIST/assets/upper.js"
    gate --scan "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"assets/upper.js"* ]]
    [[ $stderr == *"upper.example.net"* ]]
}

@test "--scan bite: a protocol-relative URL in a string is caught (C16 SEC-3)" {
    make_dist empty
    printf 'fetch("//norel.example.net/api");img.src=`//tick.example.net/x`;\n' >"$DIST/assets/rel.js"
    printf '<img src=//bare.example.net/p.png>\n' >>"$DIST/index.html"
    gate --scan "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"assets/rel.js"* ]]
    [[ $stderr == *"norel.example.net"* ]]
    [[ $stderr == *"tick.example.net"* ]]
    [[ $stderr == *"bare.example.net"* ]]
}

@test "--scan: a // comment or an escaped regex source isn't read as a protocol-relative URL" {
    make_dist empty
    printf 'a=1;// see notes.txt for why\nvar r=/^\\/\\/x.y/;\n//# sourceMappingURL=index.js.map\n' >"$DIST/assets/comments.js"
    gate --scan "$DIST"
    [ "$status" -eq 0 ]
}

@test "--scan: every finding is reported, not just the first" {
    make_dist empty
    printf 'a="https://one.example.net";\n' >"$DIST/assets/one.js"
    printf 'b="https://two.example.net";\n' >"$DIST/assets/two.js"
    gate --scan "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"assets/one.js"* ]]
    [[ $stderr == *"one.example.net"* ]]
    [[ $stderr == *"assets/two.js"* ]]
    [[ $stderr == *"two.example.net"* ]]
}

@test "--scan: a host the example config allows (but the empty one doesn't) fails" {
    make_dist empty
    printf 'const r="wss://relay.example.org/mqtt";\n' >"$DIST/assets/relay.js"
    gate --scan "$DIST"
    [ "$status" -eq 1 ]
    [[ $stderr == *"relay.example.org"* ]]
}

@test "--scan: a missing dist exits 1" {
    gate --scan "$BATS_TEST_TMPDIR/nope"
    [ "$status" -eq 1 ]
    [[ $stderr == *"nope"* ]]
}

@test "the gate is flipped on in .ai/gates-active.json (C16 activates it)" {
    [ "$(jq -r '.gates["csp-goldens"].active' "$ROOT/.ai/gates-active.json")" = true ]
}
