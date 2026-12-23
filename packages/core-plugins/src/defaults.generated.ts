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
              "id": "settings",
              "w": "SettingsPages",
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
      },
      "theme.color.surface-raised": {
        "type": "css-token",
        "token_kind": "color",
        "layer": "semantic",
        "var": "--color-surface-raised",
        "label": "Bar background",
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
          "light": "#f1f3f5",
          "dark": "#1f2328"
        }
      },
      "theme.color.muted": {
        "type": "css-token",
        "token_kind": "color",
        "layer": "semantic",
        "var": "--color-muted",
        "label": "Secondary text",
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
          "light": "#545b64",
          "dark": "#a9b1bb"
        }
      },
      "theme.color.border": {
        "type": "css-token",
        "token_kind": "color",
        "layer": "semantic",
        "var": "--color-border",
        "label": "Borders",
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
          "light": "#d0d5db",
          "dark": "#3a4048"
        }
      },
      "theme.color.accent": {
        "type": "css-token",
        "token_kind": "color",
        "layer": "semantic",
        "var": "--color-accent",
        "label": "Accent",
        "section": "Theme › Colors › Brand",
        "tier": "basic",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "qualifiers": [
          "mode"
        ],
        "default": {
          "light": "#1f5bb8",
          "dark": "#8ab4f8"
        }
      },
      "theme.color.on-accent": {
        "type": "css-token",
        "token_kind": "color",
        "layer": "semantic",
        "var": "--color-on-accent",
        "label": "Text on accent",
        "section": "Theme › Colors › Brand",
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
          "dark": "#0b1a33"
        }
      },
      "theme.color.focus": {
        "type": "css-token",
        "token_kind": "color",
        "layer": "semantic",
        "var": "--color-focus",
        "label": "Focus ring",
        "section": "Theme › Colors › Brand",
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
          "light": "#2563eb",
          "dark": "#a8c7fa"
        }
      },
      "theme.color.alert-bg": {
        "type": "css-token",
        "token_kind": "color",
        "layer": "semantic",
        "var": "--color-alert-bg",
        "label": "Alert background",
        "section": "Theme › Colors › Alerts",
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
          "light": "#fdecea",
          "dark": "#3b1717"
        }
      },
      "theme.color.alert-text": {
        "type": "css-token",
        "token_kind": "color",
        "layer": "semantic",
        "var": "--color-alert-text",
        "label": "Alert text",
        "section": "Theme › Colors › Alerts",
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
          "light": "#8a1c1c",
          "dark": "#ffd6d6"
        }
      },
      "theme.font.body": {
        "type": "css-token",
        "token_kind": "font",
        "layer": "semantic",
        "var": "--font-body",
        "label": "Body font",
        "section": "Theme › Fonts",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "system-ui, -apple-system, 'Segoe UI', 'Roboto', sans-serif"
      },
      "theme.font.weight-strong": {
        "type": "css-token",
        "token_kind": "number",
        "layer": "semantic",
        "var": "--font-weight-strong",
        "label": "Strong text weight",
        "section": "Theme › Fonts",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "600"
      },
      "theme.font-size.sm": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--font-size-sm",
        "label": "Small text size",
        "section": "Theme › Fonts",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "0.875rem"
      },
      "theme.font-size.body": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--font-size-body",
        "label": "Body text size",
        "section": "Theme › Fonts",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "1rem"
      },
      "theme.font-size.h3": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--font-size-h3",
        "label": "Section heading size",
        "section": "Theme › Fonts",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "1.125rem"
      },
      "theme.font-size.h2": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--font-size-h2",
        "label": "Page heading size",
        "section": "Theme › Fonts",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "1.375rem"
      },
      "theme.font-size.h1": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--font-size-h1",
        "label": "App title size",
        "section": "Theme › Fonts",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "1.5rem"
      },
      "theme.line-height": {
        "type": "css-token",
        "token_kind": "number",
        "layer": "semantic",
        "var": "--line-height",
        "label": "Line height",
        "section": "Theme › Fonts",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "1.5"
      },
      "theme.space.1": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--space-1",
        "label": "Spacing step 1",
        "section": "Theme › Sizing",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "0.5rem"
      },
      "theme.space.2": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--space-2",
        "label": "Spacing step 2",
        "section": "Theme › Sizing",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "1rem"
      },
      "theme.space.3": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--space-3",
        "label": "Spacing step 3",
        "section": "Theme › Sizing",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "1.5rem"
      },
      "theme.size.radius": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--radius",
        "label": "Corner radius",
        "section": "Theme › Sizing",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "6px"
      },
      "theme.size.content-max": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--content-max",
        "label": "Content width",
        "section": "Theme › Sizing",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "720px"
      },
      "theme.size.hit-target": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--size-hit-target",
        "label": "Minimum tap size",
        "section": "Theme › Sizing",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "44px",
        "min": "32px",
        "max": "64px"
      },
      "theme.size.border": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--size-border",
        "label": "Border width",
        "section": "Theme › Sizing",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "1px"
      },
      "theme.size.focus": {
        "type": "css-token",
        "token_kind": "length",
        "layer": "semantic",
        "var": "--size-focus",
        "label": "Focus ring width",
        "section": "Theme › Sizing",
        "tier": "advanced",
        "levels": [
          "built-in",
          "catalog",
          "device"
        ],
        "default": "2px"
      }
    }
  },
  {
    "dir": "settings",
    "name": "ui",
    "doc": {
      "ui.theme.scheme": {
        "label": "Color scheme",
        "type": "string",
        "default": "base",
        "enum": [
          "base"
        ],
        "enum_labels": {
          "base": "Default"
        },
        "tier": "basic",
        "description": "Color scheme. Not active yet; arrives in a later update.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "UI › Theme"
      },
      "ui.theme.mode": {
        "label": "Light or dark",
        "type": "string",
        "default": "auto",
        "enum": [
          "auto",
          "light",
          "dark"
        ],
        "enum_labels": {
          "auto": "Match the system",
          "light": "Light",
          "dark": "Dark"
        },
        "tier": "basic",
        "description": "Light, dark, or auto to follow the system. Not active yet; arrives in a later update.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "UI › Theme"
      },
      "ui.theme.density": {
        "label": "Density",
        "type": "string",
        "default": "comfortable",
        "enum": [
          "compact",
          "comfortable",
          "big"
        ],
        "enum_labels": {
          "compact": "Compact",
          "comfortable": "Comfortable",
          "big": "Big"
        },
        "tier": "basic",
        "description": "Spacing and target size. Not active yet; arrives in a later update.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "UI › Theme"
      },
      "ui.tab_cap": {
        "label": "Tab bar pages",
        "type": "number",
        "default": 4,
        "tier": "advanced",
        "description": "How many pages the tab bar shows; the menu always lists every page.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "UI › Layout"
      },
      "ui.profiles": {
        "label": "Profiles",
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
        "section": "UI › Layout"
      },
      "ui.rating_steppers": {
        "label": "Rating steppers",
        "type": "boolean",
        "default": false,
        "tier": "advanced",
        "description": "Show the rating steppers on each packed item of the trip page.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "UI › Layout"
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
