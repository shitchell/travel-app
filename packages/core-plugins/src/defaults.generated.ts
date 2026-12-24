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
        "active-trips": {
          "title": "Active trips",
          "widgets": [
            {
              "id": "active-trips",
              "w": "TripList",
              "props": {
                "active": true
              }
            }
          ]
        },
        "active-todos": {
          "title": "Stuff To Do",
          "widgets": [
            {
              "id": "where",
              "w": "WhereYouAre",
              "props": {}
            },
            {
              "id": "now",
              "w": "QueryList",
              "props": {
                "view": "now"
              }
            }
          ]
        },
        "search": {
          "title": "Search",
          "widgets": [
            {
              "id": "search",
              "w": "Search",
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
        "data-use": {
          "title": "How we use your data",
          "widgets": [
            {
              "id": "data-use",
              "w": "DataUse",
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
        "active-trips",
        "home",
        "active-todos"
      ],
      "menu": [
        "home",
        "active-trips",
        "active-todos",
        "trips",
        "search",
        "data",
        "settings"
      ]
    }
  },
  {
    "dir": "profiles",
    "name": "aqua",
    "doc": {
      "$schema": "urn:trip:schema:profiles",
      "aqua": {
        "name": "Aqua",
        "kind": "scheme",
        "extends": "base",
        "variants": {
          "light": {
            "theme.color.surface": "#f0fafc",
            "theme.color.surface-raised": "#dcf0f5",
            "theme.color.text": "#0c2a33",
            "theme.color.muted": "#3b5d67",
            "theme.color.border": "#9cc7d1",
            "theme.color.accent": "#00677a",
            "theme.color.on-accent": "#ffffff",
            "theme.color.focus": "#007c91"
          },
          "dark": {
            "theme.color.surface": "#0b1f26",
            "theme.color.surface-raised": "#12303a",
            "theme.color.text": "#e2f5f9",
            "theme.color.muted": "#9cc3cc",
            "theme.color.border": "#2b5260",
            "theme.color.accent": "#5fd4e6",
            "theme.color.on-accent": "#042229",
            "theme.color.focus": "#7fe0ef"
          }
        }
      }
    }
  },
  {
    "dir": "profiles",
    "name": "base",
    "doc": {
      "$schema": "urn:trip:schema:profiles",
      "base": {
        "name": "Default",
        "kind": "scheme"
      }
    }
  },
  {
    "dir": "profiles",
    "name": "big",
    "doc": {
      "$schema": "urn:trip:schema:profiles",
      "big": {
        "name": "Big",
        "kind": "density",
        "settings": {
          "theme.font-size.sm": "1.125rem",
          "theme.font-size.body": "1.25rem",
          "theme.font-size.h3": "1.4375rem",
          "theme.font-size.h2": "1.75rem",
          "theme.font-size.h1": "1.875rem",
          "theme.line-height": "1.6",
          "theme.space.page": "1.25rem",
          "theme.space.1": "0.625rem",
          "theme.space.2": "1.25rem",
          "theme.space.3": "1.875rem",
          "theme.size.hit-target": "3rem"
        }
      }
    }
  },
  {
    "dir": "profiles",
    "name": "comfortable",
    "doc": {
      "$schema": "urn:trip:schema:profiles",
      "comfortable": {
        "name": "Comfortable",
        "kind": "density"
      }
    }
  },
  {
    "dir": "profiles",
    "name": "compact",
    "doc": {
      "$schema": "urn:trip:schema:profiles",
      "compact": {
        "name": "Compact",
        "kind": "density",
        "settings": {
          "theme.space.page": "0.75rem",
          "theme.space.1": "0.375rem",
          "theme.space.2": "0.75rem",
          "theme.space.3": "1.125rem",
          "theme.line-height": "1.35",
          "theme.size.radius": "0.25rem"
        }
      }
    }
  },
  {
    "dir": "scorers",
    "name": "distance",
    "doc": {
      "$schema": "urn:trip:schema:scorers",
      "distance": {
        "name": "Distance",
        "description": "Nearest first; rows with no known distance sort last.",
        "dir": "asc",
        "expression": "(has(row.distance_km) && row.distance_km != null) ? dyn(double(row.distance_km)) : null"
      }
    }
  },
  {
    "dir": "scorers",
    "name": "priority",
    "doc": {
      "$schema": "urn:trip:schema:scorers",
      "priority": {
        "name": "Priority",
        "description": "Highest priority first; rows with no priority sort last.",
        "dir": "desc",
        "expression": "(has(row.priority) && row.priority != null) ? dyn(double(row.priority)) : null"
      }
    }
  },
  {
    "dir": "scorers",
    "name": "relevance",
    "doc": {
      "$schema": "urn:trip:schema:scorers",
      "relevance": {
        "name": "Relevance",
        "description": "The spiked default: soon-due Tasks, nearby rows, priority and Scheduled Activities starting soon score higher. A missing or null field adds 0.",
        "dir": "desc",
        "expression": "((has(row.due_hours) && row.due_hours != null && double(row.due_hours) < 24.0) ? 50.0 : 0.0) + ((has(row.distance_km) && row.distance_km != null) ? (double(row.distance_km) < 1.0 ? 30.0 : double(row.distance_km) < 5.0 ? 15.0 : 0.0) : 0.0) + ((has(row.priority) && row.priority != null) ? double(row.priority) * 10.0 : 0.0) + ((has(row.kind) && row.kind == 'scheduled' && has(row.starts_hours) && row.starts_hours != null && double(row.starts_hours) < 3.0) ? 40.0 : 0.0)"
      }
    }
  },
  {
    "dir": "scorers",
    "name": "time",
    "doc": {
      "$schema": "urn:trip:schema:scorers",
      "time": {
        "name": "Time",
        "description": "Soonest first: the hours until a Task is due or an Activity starts; undated rows have no score and sort last.",
        "dir": "asc",
        "expression": "(has(row.due_hours) && row.due_hours != null) ? dyn(double(row.due_hours)) : (has(row.starts_hours) && row.starts_hours != null) ? dyn(double(row.starts_hours)) : null"
      }
    }
  },
  {
    "dir": "settings",
    "name": "calendar",
    "doc": {
      "calendar.home_tz": {
        "label": "Home time zone",
        "type": "string",
        "format": "iana-zone",
        "tier": "basic",
        "description": "Times show in this zone when a trip names no place for them, such as Europe/Lisbon. Empty: this device's zone.",
        "levels": [
          "built-in",
          "catalog",
          "user"
        ],
        "section": "Notifications & calendar"
      },
      "calendar.mode": {
        "label": "Calendar output",
        "type": "string",
        "default": "export",
        "enum": [
          "export"
        ],
        "enum_labels": {
          "export": "Export a calendar file"
        },
        "tier": "advanced",
        "description": "How trip items reach your calendar app. For now only an exported calendar file, which stays on this device; a subscribed feed comes later.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Notifications & calendar"
      },
      "calendar.add_on_items": {
        "label": "Add to calendar on every item",
        "type": "boolean",
        "default": true,
        "tier": "basic",
        "description": "Shows an Add to calendar action on each event and task. The whole trip's Add to calendar is always shown.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Notifications & calendar"
      },
      "calendar.alarm_minutes": {
        "label": "Event alarm (minutes before)",
        "type": "number",
        "default": 30,
        "min": 0,
        "tier": "basic",
        "description": "How long before a scheduled event its calendar alarm rings. Some calendar apps replace imported alarms with their own.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Notifications & calendar"
      },
      "calendar.task_alarm_minutes": {
        "label": "Task reminder (minutes before)",
        "type": "number",
        "default": 15,
        "min": 0,
        "tier": "basic",
        "description": "How long before a timed task is due its reminder fires, in the app and in exported calendar alarms.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Notifications & calendar"
      },
      "calendar.allday_alarm_time": {
        "label": "Reminder time for all-day tasks",
        "type": "string",
        "default": "08:00",
        "tier": "advanced",
        "description": "The time of day, as HH:MM, a task due on a date with no time reminds you.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Notifications & calendar"
      },
      "calendar.task_component": {
        "label": "Export tasks as",
        "type": "string",
        "default": "vevent",
        "enum": [
          "vevent",
          "vtodo",
          "both"
        ],
        "enum_labels": {
          "vevent": "Calendar events",
          "vtodo": "To-dos",
          "both": "Events and to-dos"
        },
        "tier": "advanced",
        "description": "Many calendar apps ignore to-dos on import, so events are the default. With both, only the event carries the alarm.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Notifications & calendar"
      },
      "calendar.todo_window_minutes": {
        "label": "Exported task length (minutes)",
        "type": "number",
        "default": 60,
        "min": 1,
        "tier": "advanced",
        "description": "How long an exported task lasts: the gap between its start and when it is due, or its event's end.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Notifications & calendar"
      }
    }
  },
  {
    "dir": "settings",
    "name": "location",
    "doc": {
      "location.enabled": {
        "label": "Use location",
        "type": "boolean",
        "default": false,
        "tier": "basic",
        "description": "Lets the app read where you are while it is open, to offer a check-in when you stay at a place on your trip. The browser asks for permission on this device the first time.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Location & check-ins"
      },
      "checkin.prompts": {
        "label": "Check-in prompts",
        "type": "boolean",
        "default": true,
        "tier": "basic",
        "description": "Asks whether to check in when you have stayed at a place for a while.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Location & check-ins"
      },
      "location.high_accuracy": {
        "label": "High accuracy",
        "type": "boolean",
        "default": true,
        "tier": "advanced",
        "description": "Asks the device for its most exact position, which can use more battery.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Location & check-ins"
      },
      "checkin.candidates": {
        "label": "Places to check in at",
        "type": "string",
        "default": "trip",
        "enum": [
          "trip",
          "catalog"
        ],
        "enum_labels": {
          "trip": "The current trip's places",
          "catalog": "Every place with a location"
        },
        "tier": "advanced",
        "description": "Which places a check-in prompt can be for.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Location & check-ins"
      },
      "checkin.dwell_min": {
        "label": "Minutes before asking",
        "type": "number",
        "default": 5,
        "min": 0,
        "tier": "advanced",
        "description": "How many minutes you stay at a place before the app asks.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Location & check-ins"
      },
      "checkin.min_fixes": {
        "label": "Position readings before asking",
        "type": "number",
        "default": 2,
        "min": 1,
        "tier": "advanced",
        "description": "How many position readings at a place the app needs before it asks.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Location & check-ins"
      },
      "checkin.max_accuracy_m": {
        "label": "Least accurate reading used (meters)",
        "type": "number",
        "default": 100,
        "min": 1,
        "tier": "advanced",
        "description": "Readings less accurate than this, or than the place's own radius if larger, are ignored.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Location & check-ins"
      },
      "checkin.snooze_h": {
        "label": "Wait after Not now (hours)",
        "type": "number",
        "default": 4,
        "min": 0,
        "tier": "advanced",
        "description": "After Not now, how many hours before the app asks about that place again.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Location & check-ins"
      },
      "checkin.dated_before_h": {
        "label": "Hours before a planned time",
        "type": "number",
        "default": 1,
        "min": 0,
        "tier": "advanced",
        "description": "For a place planned at a time, how many hours early a check-in prompt can come.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Location & check-ins"
      },
      "checkin.dated_after_h": {
        "label": "Hours after a planned time",
        "type": "number",
        "default": 1,
        "min": 0,
        "tier": "advanced",
        "description": "For a place planned at a time, how many hours after it ends a check-in prompt can come.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip",
          "device"
        ],
        "section": "Location & check-ins"
      }
    }
  },
  {
    "dir": "settings",
    "name": "reminders",
    "doc": {
      "reminders.layers.digest": {
        "label": "Daily reminder digest",
        "type": "boolean",
        "default": false,
        "tier": "basic",
        "description": "At the digest times, this device lists the day's reminders. The push server learns only the times, never what is due. Needs notifications turned on.",
        "levels": [
          "built-in",
          "user",
          "device"
        ],
        "section": "Notifications & calendar"
      },
      "reminders.layers.sealed": {
        "label": "Reminders while the app is closed",
        "type": "boolean",
        "default": false,
        "tier": "basic",
        "description": "Task reminders for the next two weeks arrive even when the app is closed. The push server holds them encrypted and can't read them. Exported calendar files then leave those alarms out. Needs notifications turned on.",
        "levels": [
          "built-in",
          "user",
          "device"
        ],
        "section": "Notifications & calendar"
      },
      "reminders.layers.slot_minutes": {
        "label": "Reminder time rounding (minutes)",
        "type": "number",
        "default": 0,
        "min": 0,
        "tier": "advanced",
        "description": "Rounds each queued reminder down to a multiple of this many minutes, so the push server sees coarser times. A reminder is never late, at most this much early. 0: exact times.",
        "levels": [
          "built-in",
          "user",
          "device"
        ],
        "section": "Notifications & calendar"
      },
      "reminders.digest_times": {
        "label": "Digest times",
        "type": "array",
        "default": [
          "08:00"
        ],
        "tier": "advanced",
        "description": "The local times the daily digest arrives, as a list of HH:MM, for example [\\"08:00\\", \\"18:00\\"].",
        "levels": [
          "built-in",
          "user",
          "device"
        ],
        "section": "Notifications & calendar"
      }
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
        "contrast_with": [
          "theme.color.surface",
          "theme.color.surface-raised"
        ],
        "default": {
          "light": "#1a1a1a",
          "dark": "#ececec"
        }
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
        "contrast_with": [
          "theme.color.surface",
          "theme.color.surface-raised"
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
        "contrast_with": [
          "theme.color.surface",
          "theme.color.surface-raised"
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
        "contrast_with": [
          "theme.color.accent"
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
        "contrast_with": [
          "theme.color.surface",
          "theme.color.surface-raised"
        ],
        "contrast_min": 3,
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
        "contrast_with": [
          "theme.color.alert-bg"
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
    "name": "todo",
    "doc": {
      "todo.prep_horizon_days": {
        "label": "Prep horizon (days)",
        "type": "number",
        "default": 30,
        "min": 0,
        "tier": "advanced",
        "description": "How many days before a trip starts its Tasks show in Stuff To Do.",
        "levels": [
          "built-in",
          "catalog",
          "user",
          "trip"
        ],
        "section": "Stuff To Do"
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
          "base",
          "aqua"
        ],
        "enum_labels": {
          "base": "Default",
          "aqua": "Aqua"
        },
        "tier": "basic",
        "description": "The set of colors the app uses on this device.",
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
        "description": "Whether the app uses its light or dark colors. Match the system follows this device's own setting.",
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
        "description": "How much room sits around text, and how big buttons are to tap.",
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
        "description": "Show − and + buttons on each packed item of the trip page, to rate the item for this trip on each of your rating dimensions.",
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
  },
  {
    "dir": "views",
    "name": "now",
    "doc": {
      "$schema": "urn:trip:schema:views",
      "now": {
        "name": "Stuff To Do",
        "source": "things-to-do",
        "where": "row.done != true && ((row.kind == 'scheduled' && (row.days_away != null ? (double(row.days_away) >= 0.0 && double(row.days_away) <= 1.0) : (row.distance_km != null && double(row.distance_km) < params.nearby_km))) || (row.kind == 'task' && (row.due_hours != null ? double(row.due_hours) < params.due_hours : (row.distance_km != null && double(row.distance_km) < params.nearby_km))) || (row.kind == 'optional' && ((row.distance_km != null && double(row.distance_km) < params.nearby_km) || row.in_window == true)))",
        "order_by": [
          {
            "scorer": "relevance"
          }
        ],
        "params": {
          "nearby_km": {
            "default": 2,
            "min": 0,
            "description": "Nearby distance (km). How close a place must be to show under Nearby."
          },
          "due_hours": {
            "default": 48,
            "min": 0,
            "description": "Due window (hours). How soon a to-do must be due to show under Due."
          },
          "next_hours": {
            "default": 3,
            "min": 0,
            "description": "Now / next window (hours). How long before and after its start a scheduled item shows under Now / next."
          },
          "undated_last": {
            "default": true,
            "description": "Show undated items last. Items with a date or time come before those without one."
          }
        },
        "sections": [
          {
            "id": "now-next",
            "label": "Now / next",
            "where": "row.starts_hours != null && double(row.starts_hours) < params.next_hours && double(row.starts_hours) > -params.next_hours"
          },
          {
            "id": "due",
            "label": "Due",
            "where": "row.kind == 'task' && row.due_hours != null && double(row.due_hours) < params.due_hours"
          },
          {
            "id": "nearby",
            "label": "Nearby",
            "where": "row.distance_km != null && double(row.distance_km) < params.nearby_km"
          },
          {
            "id": "optional",
            "label": "Optional",
            "where": "row.kind == 'optional'"
          }
        ]
      }
    }
  }
]`) as DefaultFile[];
