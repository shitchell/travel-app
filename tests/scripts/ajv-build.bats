#!/usr/bin/env bats
# scripts/gates/ajv-build, the Ajv build gates over the validators' bundle (BUILD 6 deferred table;
# DESIGN 9; residue R3-12). `--check <metafile> <bundle>` runs only the checks: no metafile import
# (inputs or outputs) marked `"external": true`, no `Dynamic require of` in the bundle, every
# failing check reported. With no arguments it deletes the old outputs, builds @trip/core, and runs
# the same checks on packages/core/dist/validators.{meta.json,js}. Bad usage exits 2.
# Fixtures are small crafted esbuild-shaped metafiles; the build is a stub `pnpm` on PATH.

bats_require_minimum_version 1.5.0

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    REPO="$BATS_TEST_TMPDIR/repo"
    STUBS="$BATS_TEST_TMPDIR/stubs"
    FIX="$BATS_TEST_TMPDIR/fix"
    mkdir -p "$REPO/scripts/gates" "$STUBS" "$FIX"
    [ -x "$ROOT/scripts/gates/ajv-build" ]
    cp "$ROOT/scripts/gates/ajv-build" "$REPO/scripts/gates/"
    export PATH="$STUBS:$PATH" STUB_RUNS="$BATS_TEST_TMPDIR/runs"
    git -C "$REPO" init -q
    cd "$REPO"
}

# A metafile whose one input and one output import nothing external.
clean_meta() {
    cat >"$1" <<'EOF'
{
  "inputs": {
    "gen/validators.mjs": {
      "bytes": 10,
      "imports": [
        { "path": "node_modules/ajv/dist/runtime/ucs2length.js", "kind": "require-call", "original": "ajv/dist/runtime/ucs2length" },
        { "path": "node_modules/ajv-formats/dist/formats.js", "kind": "require-call", "original": "ajv-formats/dist/formats", "external": false }
      ],
      "format": "esm"
    }
  },
  "outputs": {
    "packages/core/dist/validators.js": {
      "bytes": 20,
      "inputs": {},
      "imports": [],
      "exports": ["validators"],
      "entryPoint": "gen/validators.mjs"
    }
  }
}
EOF
}

# meta_with <file> <inputs imports json> <outputs imports json>
meta_with() {
    jq -n --argjson in "$2" --argjson out "$3" '{
      inputs: { "gen/validators.mjs": { bytes: 10, imports: $in, format: "esm" } },
      outputs: { "packages/core/dist/validators.js": { bytes: 20, inputs: {}, imports: $out, exports: ["validators"] } }
    }' >"$1"
}

clean_bundle() { printf 'var validators = Object.freeze({});\nexport { validators };\n' >"$1"; }

# esbuild's runtime stub for require(<expression>).
dynamic_bundle() {
    printf 'var __require = (x) => { throw Error(%s + x + %s); };\nexport { validators };\n' \
        "'Dynamic require of \"'" "'\" is not supported'" >"$1"
}

gate() { run --separate-stderr scripts/gates/ajv-build "$@"; echo "status: $status"; echo "stdout: $output"; echo "stderr: $stderr"; }

# --- the header ---------------------------------------------------------------------------------

@test "header: keeps its Gate/Trigger/Defends/Met when/Out of scope/Cap/Threshold lines" {
    for k in 'Gate: ajv-build' 'Trigger:' 'Defends against:' 'Met when:' 'Out of scope:' 'Cap:' 'Threshold:'; do
        grep -qE "^# $k" scripts/gates/ajv-build
    done
}

@test "header: is no longer the not-built-yet placeholder" {
    run grep -qF 'not built yet' scripts/gates/ajv-build
    [ "$status" -eq 1 ]
}

@test "gates-active.json: ajv-build is active" {
    [ "$(jq -r '.gates["ajv-build"].active' "$ROOT/.ai/gates-active.json")" = true ]
}

# --- --check verdicts ---------------------------------------------------------------------------

@test "--check: a clean metafile and bundle pass with one 'ajv-build: ok' line on stdout" {
    clean_meta "$FIX/meta.json"
    clean_bundle "$FIX/bundle.js"
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 0 ]
    [ "${#lines[@]}" -eq 1 ]
    [[ ${lines[0]} == "ajv-build: ok"* ]]
}

@test "--check: an external import in inputs[*].imports fails, naming the path" {
    meta_with "$FIX/meta.json" \
        '[{"path":"ajv/dist/runtime/equal","kind":"require-call","external":true}]' '[]'
    clean_bundle "$FIX/bundle.js"
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"ajv/dist/runtime/equal"* ]]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "--check: an external import in outputs[*].imports fails, naming the path" {
    meta_with "$FIX/meta.json" '[]' \
        '[{"path":"ajv-formats/dist/formats","kind":"require-call","external":true}]'
    clean_bundle "$FIX/bundle.js"
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"ajv-formats/dist/formats"* ]]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "--check: several external imports are each named" {
    meta_with "$FIX/meta.json" \
        '[{"path":"ext-in-one","kind":"import-statement","external":true},{"path":"ext-in-two","kind":"require-call","external":true}]' \
        '[{"path":"ext-out-one","kind":"import-statement","external":true}]'
    clean_bundle "$FIX/bundle.js"
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"ext-in-one"* ]]
    [[ $stderr == *"ext-in-two"* ]]
    [[ $stderr == *"ext-out-one"* ]]
}

@test "--check: an import with \"external\": false is not a finding" {
    meta_with "$FIX/meta.json" \
        '[{"path":"not-external-in","kind":"require-call","external":false}]' \
        '[{"path":"not-external-out","kind":"import-statement","external":false}]'
    clean_bundle "$FIX/bundle.js"
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 0 ]
    [[ $output == "ajv-build: ok"* ]]
}

@test "--check: 'Dynamic require of' in the bundle fails, and stderr says so" {
    clean_meta "$FIX/meta.json"
    dynamic_bundle "$FIX/bundle.js"
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"Dynamic require of"* ]]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "--check: an external import and a Dynamic require together report both" {
    meta_with "$FIX/meta.json" \
        '[{"path":"both-ext-path","kind":"require-call","external":true}]' '[]'
    dynamic_bundle "$FIX/bundle.js"
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"both-ext-path"* ]]
    [[ $stderr == *"Dynamic require of"* ]]
}

# --- the static scan: dynamic import and runtime code generation (residue R3-14) ---------------

# bundle_with <file> <line>: a bundle whose validator carries <line> on a path `{}` doesn't take.
bundle_with() {
    printf 'var validators = Object.freeze({\n  a: (d) => {\n    if (d && d.deep) {\n      %s\n    }\n    return true;\n  }\n});\nexport { validators };\n' "$2" >"$1"
}

@test "--check: a non-literal import(x) left in the bundle fails, naming it and its line" {
    clean_meta "$FIX/meta.json"
    bundle_with "$FIX/bundle.js" 'import(d.deep);'
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"import("* ]]
    [[ $stderr == *":4:"* || $stderr == *"line 4"* ]]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "--check: new Function( in the bundle fails, naming it" {
    clean_meta "$FIX/meta.json"
    bundle_with "$FIX/bundle.js" 'new Function("return 1")();'
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"Function("* ]]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "--check: a bare Function( call in the bundle fails" {
    clean_meta "$FIX/meta.json"
    bundle_with "$FIX/bundle.js" 'Function ("return 1")();'
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"Function"* ]]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "--check: eval( in the bundle fails, naming it" {
    clean_meta "$FIX/meta.json"
    bundle_with "$FIX/bundle.js" 'eval(d.deep);'
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"eval("* ]]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "--check: words like isFunction( / retrieval( / import.meta still pass" {
    clean_meta "$FIX/meta.json"
    bundle_with "$FIX/bundle.js" 'isFunction(d); retrieval(d); toFunction(d); var u = import.meta.url; var e = "evaluate";'
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 0 ]
    [[ $output == "ajv-build: ok"* ]]
}

@test "--check: a scan finding and an external import together report both" {
    meta_with "$FIX/meta.json" \
        '[{"path":"scan-ext-path","kind":"require-call","external":true}]' '[]'
    bundle_with "$FIX/bundle.js" 'import(d.deep); new Function("return 1")();'
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"scan-ext-path"* ]]
    [[ $stderr == *"import("* ]]
    [[ $stderr == *"Function("* ]]
}

@test "--check: a missing metafile fails, naming it" {
    clean_bundle "$FIX/bundle.js"
    gate --check "$FIX/no-such-meta.json" "$FIX/bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"no-such-meta.json"* ]]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "--check: a missing bundle fails, naming it" {
    clean_meta "$FIX/meta.json"
    gate --check "$FIX/meta.json" "$FIX/no-such-bundle.js"
    [ "$status" -eq 1 ]
    [[ $stderr == *"no-such-bundle.js"* ]]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "--check: a metafile that isn't JSON fails closed" {
    printf 'not json {' >"$FIX/meta.json"
    clean_bundle "$FIX/bundle.js"
    gate --check "$FIX/meta.json" "$FIX/bundle.js"
    [ "$status" -ne 0 ]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "bad usage: --check with one file exits 2" {
    clean_meta "$FIX/meta.json"
    gate --check "$FIX/meta.json"
    [ "$status" -eq 2 ]
}

@test "bad usage: --check with three files exits 2" {
    clean_meta "$FIX/meta.json"
    clean_bundle "$FIX/bundle.js"
    gate --check "$FIX/meta.json" "$FIX/bundle.js" "$FIX/bundle.js"
    [ "$status" -eq 2 ]
}

@test "bad usage: an unknown option exits 2" {
    gate --bogus
    [ "$status" -eq 2 ]
}

# --- the no-argument form: build, then check ----------------------------------------------------

DIST=packages/core/dist

# A pnpm that records its arguments and whether the old outputs existed when it ran, then runs
# $STUB_ACTION (a shell snippet: write fixtures, exit with a code).
stub_pnpm() {
    cat >"$STUBS/pnpm" <<'EOF'
#!/usr/bin/env bash
echo "pnpm $*" >>"$STUB_RUNS"
for f in packages/core/dist/validators.js packages/core/dist/validators.meta.json; do
    if [ -e "$f" ]; then echo "present $f" >>"$STUB_RUNS"; else echo "absent $f" >>"$STUB_RUNS"; fi
done
eval "$STUB_ACTION"
EOF
    chmod +x "$STUBS/pnpm"
    export STUB_ACTION="$1" FIX
}

old_outputs() {
    mkdir -p "$DIST"
    clean_meta "$DIST/validators.meta.json"
    clean_bundle "$DIST/validators.js"
}

@test "no args: runs exactly pnpm --filter @trip/core run build" {
    stub_pnpm 'exit 1'
    gate
    [ "$(grep '^pnpm ' "$STUB_RUNS")" = 'pnpm --filter @trip/core run build' ]
}

@test "no args: a failing build exits 1 with 'ajv-build: build error' on stderr" {
    old_outputs
    stub_pnpm 'exit 1'
    gate
    [ "$status" -eq 1 ]
    [[ $stderr == *"ajv-build: build error"* ]]
    [[ $output != *"ajv-build: ok"* ]]
}

@test "no args: the old validators.js and validators.meta.json are deleted before the build runs" {
    old_outputs
    stub_pnpm 'exit 1'
    gate
    grep -qxF 'absent packages/core/dist/validators.js' "$STUB_RUNS"
    grep -qxF 'absent packages/core/dist/validators.meta.json' "$STUB_RUNS"
    [ ! -e "$DIST/validators.js" ]
    [ ! -e "$DIST/validators.meta.json" ]
}

@test "no args: a build that leaves clean outputs passes with 'ajv-build: ok'" {
    stub_pnpm 'mkdir -p packages/core/dist && cp "$FIX/meta.json" packages/core/dist/validators.meta.json && cp "$FIX/bundle.js" packages/core/dist/validators.js'
    clean_meta "$FIX/meta.json"
    clean_bundle "$FIX/bundle.js"
    gate
    [ "$status" -eq 0 ]
    [[ ${lines[${#lines[@]} - 1]} == "ajv-build: ok"* ]]
}

@test "no args: a build whose bundle has a Dynamic require fails the check" {
    stub_pnpm 'mkdir -p packages/core/dist && cp "$FIX/meta.json" packages/core/dist/validators.meta.json && cp "$FIX/bundle.js" packages/core/dist/validators.js'
    clean_meta "$FIX/meta.json"
    dynamic_bundle "$FIX/bundle.js"
    gate
    [ "$status" -eq 1 ]
    [[ $stderr == *"Dynamic require of"* ]]
}

@test "no args: a build that succeeds but writes no outputs fails, naming the missing file" {
    old_outputs
    stub_pnpm 'exit 0'
    gate
    [ "$status" -eq 1 ]
    [[ $stderr == *"validators"* ]]
    [[ $output != *"ajv-build: ok"* ]]
}
