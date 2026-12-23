// Generated from defaults/manifest.json by scripts/gen-manifest.mjs; do not edit.
import type { BuiltinManifest } from './manifest-types.js';

/** The built-in collection manifest (defaults/manifest.json), as read at build time. */
export const manifest = JSON.parse(`{
  "$schema": "urn:trip:schema:manifest",
  "schema": 1,
  "collections": {
    "roles": {
      "paths": [
        "roles.json"
      ],
      "schema": "urn:trip:schema:roles",
      "roots": [
        "catalog",
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)*$",
      "behaviors": [
        "annotatable"
      ]
    },
    "models": {
      "paths": [
        "models.json"
      ],
      "schema": "urn:trip:schema:models",
      "roots": [
        "catalog",
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)+$"
    },
    "owned": {
      "paths": [
        "owned.json"
      ],
      "schema": "urn:trip:schema:owned",
      "roots": [
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)+#[1-9][0-9]*$"
    },
    "kits": {
      "paths": [
        "kits.json"
      ],
      "schema": "urn:trip:schema:kits",
      "roots": [
        "catalog",
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)*$",
      "identity": {
        "items": [
          "role",
          "instance"
        ]
      }
    },
    "relations": {
      "paths": [
        "relations.json"
      ],
      "schema": "urn:trip:schema:relations",
      "roots": [
        "catalog",
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)*$"
    },
    "presets": {
      "paths": [
        "presets.json"
      ],
      "schema": "urn:trip:schema:presets",
      "roots": [
        "catalog",
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)*$",
      "identity": {
        "legs": [
          "location",
          "from"
        ],
        "tasks": [
          "id"
        ],
        "optional_activities": [
          "activity"
        ]
      }
    },
    "trips": {
      "paths": [
        "trips/*.json"
      ],
      "schema": "urn:trip:schema:trips",
      "roots": [
        "user"
      ],
      "idPattern": "^[0-9]{4}-(0[1-9]|1[0-2])-[a-z0-9]+(-[a-z0-9]+)*$",
      "identity": {
        "legs": [
          "location",
          "from"
        ],
        "tasks": [
          "id"
        ],
        "optional_activities": [
          "activity"
        ]
      }
    },
    "locations": {
      "paths": [
        "locations.json"
      ],
      "schema": "urn:trip:schema:locations",
      "roots": [
        "catalog",
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)*$"
    },
    "languages": {
      "paths": [
        "languages.json"
      ],
      "schema": "urn:trip:schema:languages",
      "roots": [
        "catalog",
        "user"
      ]
    },
    "phrases": {
      "paths": [
        "phrases.json"
      ],
      "schema": "urn:trip:schema:phrases",
      "roots": [
        "catalog",
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)*$"
    },
    "phrase-categories": {
      "paths": [
        "phrase-categories.json"
      ],
      "schema": "urn:trip:schema:phrase-categories",
      "roots": [
        "catalog",
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)*$"
    },
    "activities": {
      "paths": [
        "activities.json"
      ],
      "schema": "urn:trip:schema:activities",
      "roots": [
        "catalog",
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)*$"
    },
    "tasks": {
      "paths": [
        "tasks.json"
      ],
      "schema": "urn:trip:schema:tasks",
      "roots": [
        "catalog",
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)*$",
      "identity": [
        "id"
      ],
      "behaviors": [
        "merge"
      ]
    },
    "calendar": {
      "paths": [
        "calendar/*.json"
      ],
      "schema": "urn:trip:schema:calendar",
      "roots": [
        "user"
      ]
    },
    "visits": {
      "paths": [
        "visits/*.json"
      ],
      "schema": "urn:trip:schema:visits",
      "roots": [
        "user"
      ],
      "idPattern": "^[0-9A-Z]{26}$"
    },
    "rating-dimensions": {
      "paths": [
        "ratings/dimensions.json"
      ],
      "schema": "urn:trip:schema:rating-dimensions",
      "roots": [
        "user"
      ],
      "idPattern": "^[a-z0-9]+(-[a-z0-9]+)*(\\\\.[a-z0-9]+(-[a-z0-9]+)*)*$"
    },
    "ratings": {
      "paths": [
        "ratings/*.json"
      ],
      "schema": "urn:trip:schema:ratings",
      "roots": [
        "user"
      ],
      "recordPerFile": true
    },
    "ticks": {
      "paths": [
        "state/ticks.json"
      ],
      "schema": "urn:trip:schema:ticks",
      "roots": [
        "user"
      ]
    },
    "checkin-state": {
      "paths": [
        "state/checkin.json"
      ],
      "schema": "urn:trip:schema:checkin-state",
      "roots": [
        "user"
      ]
    },
    "ops": {
      "paths": [
        "ops/*/*.jsonl"
      ],
      "schema": "urn:trip:schema:ops",
      "roots": [
        "user"
      ]
    },
    "clock": {
      "paths": [
        "state/clock.json"
      ],
      "schema": "urn:trip:schema:clock",
      "roots": [
        "user"
      ]
    },
    "watermark": {
      "paths": [
        "state/watermark.json"
      ],
      "schema": "urn:trip:schema:watermark",
      "roots": [
        "user"
      ]
    },
    "quarantine": {
      "paths": [
        "state/quarantine.json"
      ],
      "schema": "urn:trip:schema:quarantine",
      "roots": [
        "user"
      ]
    },
    "users": {
      "paths": [
        "users.json"
      ],
      "schema": "urn:trip:schema:users",
      "roots": [
        "catalog"
      ],
      "idPattern": "^~[a-z0-9]+(-[a-z0-9]+)*$"
    },
    "views": {
      "paths": [
        "views.json"
      ],
      "schema": "urn:trip:schema:views",
      "roots": [
        "catalog",
        "user"
      ],
      "behaviors": [
        "merge"
      ]
    },
    "scorers": {
      "paths": [
        "scorers.json"
      ],
      "schema": "urn:trip:schema:scorers",
      "roots": [
        "catalog",
        "user"
      ],
      "behaviors": [
        "merge"
      ]
    },
    "settings": {
      "paths": [
        "settings/*.json"
      ],
      "schema": "urn:trip:schema:settings",
      "roots": [
        "catalog",
        "user"
      ],
      "behaviors": [
        "merge"
      ]
    },
    "layouts": {
      "paths": [
        "layouts/*.json"
      ],
      "schema": "urn:trip:schema:layouts",
      "roots": [
        "catalog",
        "user"
      ],
      "identity": [
        "id"
      ],
      "behaviors": [
        "merge"
      ]
    },
    "profiles": {
      "paths": [
        "profiles/*.json"
      ],
      "schema": "urn:trip:schema:profiles",
      "roots": [
        "catalog",
        "user"
      ],
      "behaviors": [
        "merge"
      ]
    },
    "templates": {
      "paths": [
        "templates/*.json"
      ],
      "schema": "urn:trip:schema:templates",
      "roots": [
        "catalog",
        "user"
      ],
      "behaviors": [
        "merge"
      ]
    },
    "vocab": {
      "paths": [
        "vocab.json"
      ],
      "schema": "urn:trip:schema:vocab",
      "roots": [
        "catalog"
      ]
    }
  }
}`) as BuiltinManifest;
