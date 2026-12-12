// Generated from defaults/<dir>/*.json by scripts/gen-manifest.mjs; do not edit.
import type { DefaultFile } from './defaults-types.js';

/** Every defaults/<dir>/*.json file (with its $schema, if any), dirs and files sorted. */
export const defaultFiles = JSON.parse(`[
  {
    "dir": "layouts",
    "name": "default",
    "doc": {
      "$schema": "urn:trip:schema:layouts",
      "pages": {
        "home": {
          "title": "Home",
          "widgets": [
            {
              "id": "trips",
              "w": "TripList",
              "props": {
                "title": "Trips"
              }
            },
            {
              "id": "all-data",
              "w": "PageLink",
              "props": {
                "page": "data",
                "label": "All data"
              }
            }
          ]
        },
        "data": {
          "title": "All data",
          "widgets": [
            {
              "id": "collections",
              "w": "CollectionIndex",
              "props": {}
            }
          ]
        },
        "trips": {
          "title": "Trips",
          "widgets": [
            {
              "id": "trips",
              "w": "TripList",
              "props": {}
            }
          ]
        },
        "settings": {
          "title": "Settings",
          "widgets": [
            {
              "id": "settings-raw",
              "w": "SettingsRaw",
              "props": {}
            }
          ]
        },
        "trip": {
          "title": "Trip",
          "widgets": [
            {
              "id": "loadout",
              "w": "QueryList",
              "props": {
                "view": "loadout",
                "title": "Packing list"
              }
            },
            {
              "id": "tasks",
              "w": "TaskList",
              "props": {
                "title": "To-dos"
              }
            },
            {
              "id": "ratings",
              "w": "TripRatings",
              "props": {
                "title": "Ratings"
              }
            }
          ]
        }
      },
      "tabs": [
        "home",
        "trips"
      ],
      "menu": [
        "home",
        "trips",
        "settings"
      ]
    }
  },
  {
    "dir": "settings",
    "name": "theme-tokens",
    "doc": {
      "theme.color.surface": {
        "type": "css-token",
        "token_kind": "color",
        "layer": "semantic",
        "var": "--color-surface",
        "label": "Page background",
        "section": "Theme › Colors › Surfaces",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "qualifiers": [
          "mode"
        ],
        "default": {
          "light": "#fff",
          "dark": "#121212"
        }
      },
      "theme.color.text": {
        "type": "css-token",
        "token_kind": "color",
        "layer": "semantic",
        "var": "--color-text",
        "label": "Text",
        "section": "Theme › Colors › Text",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "qualifiers": [
          "mode"
        ],
        "default": {
          "light": "#1a1a1a",
          "dark": "#ececec"
        }
      },
      "theme.space.page": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--space-page",
        "label": "Page margin",
        "section": "Theme › Sizing",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "16px"
      }
    }
  },
  {
    "dir": "settings",
    "name": "ui",
    "doc": {
      "ui.tab_cap": {
        "type": "number",
        "default": 4,
        "tier": "basic",
        "description": "How many pages the tab bar shows; the menu always lists every page.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Layout"
      },
      "ui.profiles": {
        "type": "array",
        "default": [],
        "tier": "advanced",
        "description": "Profiles to apply, in order; each level adds to the ones below it.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Profiles"
      },
      "ui.rating_steppers": {
        "type": "boolean",
        "default": false,
        "tier": "basic",
        "description": "Show the rating steppers on each packed item of the trip page.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Trip page"
      }
    }
  },
  {
    "dir": "views",
    "name": "loadout",
    "doc": {
      "$schema": "urn:trip:schema:views",
      "loadout": {
        "name": "Packing list",
        "source": "loadout",
        "group_by": "kit"
      }
    }
  }
]`) as DefaultFile[];
