#!/usr/bin/env bash
# guard-host (plan v0.2 C17; S7S-01): see lib/guard-host.mjs. A missing node or a crash exits
# non-zero, which the settings entry's "onFailure": "block" turns into a block (fail closed).
exec node "$(dirname "${BASH_SOURCE[0]}")/lib/guard-host.mjs"
