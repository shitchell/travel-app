#!/usr/bin/env bash
# guard-protected (BUILD 7.2): see lib/guard-protected.mjs. A missing node or a crash exits non-zero, which
# the settings entry's "onFailure": "block" turns into a block (fail closed).
exec node "$(dirname "${BASH_SOURCE[0]}")/lib/guard-protected.mjs"
