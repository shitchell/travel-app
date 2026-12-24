#!/usr/bin/env bats
# The device suite's item selection and its geo route (plan v0.2 C25b; spec S7), without an
# emulator: run.mjs runs on import (the emulator guard first), so the pure parts live in modules
# it imports (proposed seams):
#   tests/device-suite/items.mjs  DEFAULT_ITEMS; selectItems(argv) -> the items to run
#                                 (`--items a,b` picks those; none -> DEFAULT_ITEMS; an unknown
#                                 item throws, so a typo can't run nothing and pass)
#   tests/device-suite/geo.mjs    geoFixArgs({lat, lon}) -> `adb emu geo fix` argv, longitude
#                                 first; geoRoute({lat, lon}, {fromM, steps}) -> the fixes from
#                                 ~fromM metres away into the target, in order

setup() {
    ROOT=$(cd "$BATS_TEST_DIRNAME/../.." && pwd)
    TMP=$(cd "$BATS_TEST_TMPDIR" && pwd -P)
    SUITE="$ROOT/tests/device-suite"
}

# js <module>: runs stdin as an async ES module body with `m` (that module) and `out(value)` in
# scope, bounded to 20 s.
js() {
    local body
    body=$(cat)
    printf '%s\n' \
        "import * as m from '$SUITE/$1';" \
        "const out = (v) => console.log(JSON.stringify(v));" \
        "$body" >"$TMP/run.mjs"
    timeout 20 node "$TMP/run.mjs"
}

# ---------------------------------------------------------------- items

@test "selectItems: --items first-run selects only first-run" {
    run js items.mjs <<<"out(m.selectItems(['--items', 'first-run']));"
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '["first-run"]' ]
}

@test "selectItems: no --items runs the default list: the paired items, then first-run last" {
    run js items.mjs <<<"out({ sel: m.selectItems([]), def: m.DEFAULT_ITEMS, paired: m.PAIRED_ITEMS });"
    [ "$status" -eq 0 ]
    node -e '
      const { sel, def, paired } = JSON.parse(process.argv[1]);
      if (JSON.stringify(sel) !== JSON.stringify(def)) throw new Error("no --items is not the default: " + JSON.stringify(sel));
      for (const i of ["offline-render", "flush-on-reconnect", "push-notify", "sealed-doze", "location-checkin"]) {
        if (!def.includes(i)) throw new Error("default lacks " + i);
        if (!paired.includes(i)) throw new Error("paired lacks " + i);
      }
      if (def.at(-1) !== "first-run") throw new Error("first-run is not the last default item: " + JSON.stringify(def));
      if (paired.includes("first-run")) throw new Error("first-run is a paired item");
    ' "${lines[-1]}"
}

@test "selectItems: an unknown item throws naming it (a typo never runs nothing and passes)" {
    run js items.mjs <<<"try { out(m.selectItems(['--items', 'frist-run'])); } catch (e) { out('threw: ' + e.message); }"
    [ "$status" -eq 0 ]
    [[ ${lines[-1]} == '"threw: '*frist-run* ]]
}

@test "run.mjs takes its items from items.mjs's selectItems (the seam isn't dead code)" {
    grep -qE "from '\./items\.mjs'" "$SUITE/run.mjs"
    grep -q 'selectItems(' "$SUITE/run.mjs"
}

# ---------------------------------------------------------------- the geo route (adb emu geo fix)

@test "geoFixArgs: adb emu geo fix takes longitude first, then latitude" {
    run js geo.mjs <<<"out(m.geoFixArgs({ lat: 37.8086, lon: -122.4098 }));"
    [ "$status" -eq 0 ]
    [ "${lines[-1]}" = '["emu","geo","fix","-122.4098","37.8086"]' ]
}

@test "geoRoute: starts about 1 km from the target, never moves away, and ends inside a 150 m radius" {
    run js geo.mjs <<'EOF'
const target = { lat: 37.8086, lon: -122.4098 };
const route = m.geoRoute(target, { fromM: 1000, steps: 12 });
const R = 6371000, rad = (d) => (d * Math.PI) / 180;
const dist = (p) => {
  const dLat = rad(p.lat - target.lat), dLon = rad(p.lon - target.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(target.lat)) * Math.cos(rad(p.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
out(route.map(dist));
EOF
    [ "$status" -eq 0 ]
    node -e '
      const d = JSON.parse(process.argv[1]);
      if (d.length < 2) throw new Error("too few fixes: " + d.length);
      if (d[0] < 800 || d[0] > 1200) throw new Error("first fix at " + d[0] + " m");
      for (let i = 1; i < d.length; i++) if (d[i] > d[i - 1] + 1e-6) throw new Error("moves away at " + i);
      if (d.at(-1) > 150) throw new Error("last fix " + d.at(-1) + " m out");
    ' "${lines[-1]}"
}
