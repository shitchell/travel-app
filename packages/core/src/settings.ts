/**
 * The settings registry and the one layer stack (DESIGN §15.5; design:D155, design:D156; plan
 * v0.1 C13; spec-gate digest `.ai/c13-spec.md` S1, S8, GAP-S1, GAP-S5, GAP-SF1).
 *
 * - `createSettingsRegistry()`: `registerSettings(namespace, fragment)` takes a fragment of
 *   declarations `{type, default?, tier, description?, levels, section, qualifiers?, enum?,
 *   format?, …}`, all or nothing. A declaration without `default` is unset until a level sets it
 *   (chunk 46: `calendar.home_tz`); `format: "iana-zone"` checks a string as a time zone `Intl`
 *   knows.
 * - `buildSettingsStack({registry, levels, profiles, safe})`: the stored levels and the profiles
 *   they select, as the 8 layers `built-in → catalog → user's profiles → user → trip's profiles →
 *   trip → device's profiles → device`; what a layer can't hold becomes a warning.
 * - `resolveSetting(stack, key)`: the highest layer that sets the key wins; `ui.profiles`
 *   concatenates across levels (`+` semantics).
 * - `validateSettingsChange(registry, level, changes)`: what an edit at one level is checked for.
 * - `settingsFields(registry)`: the editable-field registrations of the user-level keys (GAP-S1).
 *
 * Pure, no `node:` imports: the app runs it too (`travel-app:P24`).
 */
import { fitsType, isObject, isPlainId } from './registry.js';
import type { FieldRegistration, FieldType } from './registry.js';

/** The 8-entry layer stack, lowest first (DESIGN §15.5). */
export const LAYERS = [
  'built-in',
  'catalog',
  'user-profiles',
  'user',
  'trip-profiles',
  'trip',
  'device-profiles',
  'device',
] as const;
export type LayerName = (typeof LAYERS)[number];

/** The five storage levels, lowest first (DESIGN §15.5). */
export const LEVELS = ['built-in', 'catalog', 'user', 'trip', 'device'] as const;
export type Level = (typeof LEVELS)[number];

/** The levels stored outside the built-in defaults. */
type StoredLevel = Exclude<Level, 'built-in'>;
const STORED: readonly StoredLevel[] = ['catalog', 'user', 'trip', 'device'];

/** The levels that select profiles, each with the layer its profiles sit in. */
const SELECTING: Readonly<Partial<Record<StoredLevel, LayerName>>> = {
  user: 'user-profiles',
  trip: 'trip-profiles',
  device: 'device-profiles',
};

/** The levels a profile can be stored at, highest first (DESIGN §15.5 "Profiles"). */
const PROFILE_HOMES = ['user', 'catalog', 'built-in'] as const;
type ProfileHome = (typeof PROFILE_HOMES)[number];

export type SettingType = 'boolean' | 'number' | 'string' | 'array' | 'object' | 'css-token';
const SETTING_TYPES: readonly string[] = [
  'boolean',
  'number',
  'string',
  'array',
  'object',
  'css-token',
];

export type SettingFormat = 'iana-zone';
const SETTING_FORMATS: readonly string[] = ['iana-zone'];

/** The key that selects profiles; its values concatenate across levels. */
export const PROFILES_KEY = 'ui.profiles';

/** Members of a stored settings file that are not settings. */
const NOT_SETTINGS: ReadonlySet<string> = new Set(['$schema', 'v']);

/** One registered setting: its fragment's declaration, plus its key and namespace. */
export interface SettingDeclaration {
  key: string;
  namespace: string;
  type: SettingType;
  /** Absent: the setting has no value until some level sets it (chunk 46; design:D164). */
  default?: unknown;
  tier: 'basic' | 'advanced';
  description?: string;
  levels: readonly Level[];
  section: string;
  /** A sub-heading within the section's page (C23a S2), e.g. `View: <name>`. */
  group?: string;
  /** A short name for the settings page (C23a review UX2); the description's first sentence else. */
  label?: string;
  /** Display text by enum value, for a select (C23a review UX3). */
  enum_labels?: Readonly<Record<string, string>>;
  qualifiers?: readonly string[];
  enum?: readonly unknown[];
  /** A further check on a string's value: `iana-zone`, a time zone `Intl` accepts (chunk 46). */
  format?: SettingFormat;
  /** css-token members (DESIGN §15.8): `token_kind`, `layer`, `var`, `label`, … */
  [extra: string]: unknown;
}

export type SettingsErrorCode = 'duplicate-key' | 'bad-declaration';

/** A refused registration: `code` names it, `key` the declaration at fault. */
export class SettingsError extends Error {
  readonly code: SettingsErrorCode;
  readonly key: string;
  constructor(code: SettingsErrorCode, key: string, message: string) {
    super(message);
    this.name = 'SettingsError';
    this.code = code;
    this.key = key;
  }
}

export interface SettingsRegistry {
  /** Registers every declaration of a fragment, or none (throws `SettingsError`). */
  registerSettings(namespace: string, fragment: Record<string, unknown>): void;
  get(key: string): SettingDeclaration | undefined;
  /** Every registered key, in registration order. */
  keys(): string[];
}

/** The field type a setting's values are checked as. */
const fieldType = (type: SettingType): FieldType => type;

/** A field registration for a declaration (its type and enum), for value checks. */
function fieldFor(decl: SettingDeclaration): FieldRegistration {
  const reg: FieldRegistration = {
    collection: 'settings',
    field: decl.key,
    type: fieldType(decl.type),
    policy: 'lww',
    kind: 'editable',
  };
  if (decl.enum !== undefined) reg.enum = decl.enum;
  return reg;
}

/**
 * Whether `zone` names a time zone the runtime's `Intl` accepts, as written (no surrounding
 * whitespace, which `Intl` would forgive).
 */
export function isIanaZone(zone: unknown): boolean {
  if (typeof zone !== 'string' || zone === '' || zone.trim() !== zone) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Whether a value fits a declaration's type, enum and format. */
function fits(decl: SettingDeclaration, value: unknown): boolean {
  if (value === null || !fitsType(fieldFor(decl), value)) return false;
  return decl.format !== 'iana-zone' || isIanaZone(value);
}

/**
 * Why a key cannot name a setting, or undefined. `$schema` and `v` are a stored file's own
 * members, so a setting under them would let the fold write a file `trip validate` rejects
 * (C7-13); a `*` would turn the key into a wildcard field registration.
 */
function keyProblem(key: string): string | undefined {
  if (NOT_SETTINGS.has(key)) return 'is a settings file member, not a setting';
  if (key.includes('*')) return 'a setting key holds no *';
  return undefined;
}

/** A fragment member as a declaration, or the reason it is not one. */
function readDeclaration(
  namespace: string,
  key: string,
  raw: unknown,
): SettingDeclaration | string {
  if (!isObject(raw)) return 'a declaration is an object';
  const { type, tier, levels, section, group, description, qualifiers } = raw;
  if (typeof type !== 'string' || !SETTING_TYPES.includes(type)) {
    return `type is one of ${SETTING_TYPES.join(', ')}`;
  }
  // An absent default is an unset setting; a present one must be a value (and fit, below).
  if (Object.hasOwn(raw, 'default') && raw['default'] === undefined) return 'no default';
  if (tier !== 'basic' && tier !== 'advanced') return 'tier is basic or advanced';
  if (
    !Array.isArray(levels) ||
    levels.length === 0 ||
    !levels.every((l) => (LEVELS as readonly unknown[]).includes(l))
  ) {
    return `levels is a non-empty list of ${LEVELS.join(', ')}`;
  }
  if (typeof section !== 'string' || section === '') return 'no section';
  if (group !== undefined && (typeof group !== 'string' || group === '')) {
    return 'group is a non-empty string';
  }
  if (description !== undefined && typeof description !== 'string') {
    return 'description is a string';
  }
  const { label, enum_labels: enumLabels } = raw;
  if (label !== undefined && (typeof label !== 'string' || label === '')) {
    return 'label is a non-empty string';
  }
  if (
    enumLabels !== undefined &&
    (!isObject(enumLabels) || !Object.values(enumLabels).every((t) => typeof t === 'string'))
  ) {
    return 'enum_labels maps values to text';
  }
  if (
    qualifiers !== undefined &&
    (!Array.isArray(qualifiers) || !qualifiers.every((q) => typeof q === 'string'))
  ) {
    return 'qualifiers is a list of names';
  }
  if (raw['enum'] !== undefined && !Array.isArray(raw['enum'])) return 'enum is a list';
  const { format } = raw;
  if (format !== undefined) {
    if (typeof format !== 'string' || !SETTING_FORMATS.includes(format)) {
      return `format is one of ${SETTING_FORMATS.join(', ')}`;
    }
    if (type !== 'string') return 'format applies to a string';
  }
  const decl = {
    ...structuredClone(raw),
    key,
    namespace,
  } as SettingDeclaration;
  if (Object.hasOwn(decl, 'default') && !fits(decl, decl.default)) {
    return `the default is not a valid ${type}`;
  }
  return decl;
}

export function createSettingsRegistry(): SettingsRegistry {
  const decls = new Map<string, SettingDeclaration>();
  return {
    registerSettings(namespace, fragment) {
      const fresh: SettingDeclaration[] = [];
      for (const [key, raw] of Object.entries(fragment)) {
        // A fragment file's own `$schema` tag (a string) is not a setting.
        if (key === '$schema' && typeof raw === 'string') continue;
        const badKey = keyProblem(key);
        if (badKey !== undefined) {
          throw new SettingsError('bad-declaration', key, `${key}: ${badKey}`);
        }
        if (decls.has(key) || fresh.some((d) => d.key === key)) {
          throw new SettingsError('duplicate-key', key, `${key} is already registered`);
        }
        const decl = readDeclaration(namespace, key, raw);
        if (typeof decl === 'string') {
          throw new SettingsError('bad-declaration', key, `${key}: ${decl}`);
        }
        fresh.push(decl);
      }
      for (const decl of fresh) decls.set(decl.key, decl);
    },
    get: (key) => decls.get(key),
    keys: () => [...decls.keys()],
  };
}

/** A setting value at one layer; `profile` names the profile that set it, in a profile layer. */
interface Entry {
  value: unknown;
  profile?: string;
}

/** One layer of the stack: the values it sets. */
export interface StackLayer {
  layer: LayerName;
  values: ReadonlyMap<string, Entry>;
}

/** A value the stack ignored, and why. */
export interface SettingsWarning {
  code:
    | 'unknown-key'
    | 'level-not-allowed'
    | 'wrong-type'
    | 'unknown-profile'
    | 'profile-selects-profiles'
    | 'profile-extends-cycle'
    | 'not-a-token';
  message: string;
  key?: string;
  layer?: LayerName;
  profile?: string;
  /** Where in the profile record the key sits: `settings` (absent) or `variants/<mode>`. */
  at?: string;
}

export interface SettingsStack {
  registry: SettingsRegistry;
  /** The stored layers, lowest first (built-in is the registry's defaults). */
  layers: readonly StackLayer[];
  warnings: SettingsWarning[];
  /** The concatenated `ui.profiles` selection, and the highest level that set any of it. */
  selection: { value: string[]; layer?: LayerName };
}

/** A stored profile: a bundle of settings (and layout changes, which layout.ts reads). */
export interface ProfileRecord {
  extends?: string;
  settings?: Record<string, unknown>;
  /**
   * The qualifiers it applies under (`{scheme: 'aqua', mode: 'dark'}`): selected, it applies only
   * when each one named equals the current one (DESIGN §15.5 "Qualifiers"; L2 H1).
   */
  qualifiers?: Record<string, string>;
  /**
   * A theme profile's kind (`scheme` or `density`, DESIGN §15.8; chunk 44 S1); absent (or any
   * other kind, e.g. `context`) is an ordinary settings profile.
   */
  kind?: string;
  /** A scheme's per-mode settings: `{light?, dark?, …}`, each setting key → value. */
  variants?: Record<string, Record<string, unknown>>;
  /** A scheme's or density's shown name. */
  name?: string;
  [extra: string]: unknown;
}

export interface SettingsStackInput {
  registry: SettingsRegistry;
  /** Each stored level's values, as its file holds them (`$schema` and `v` are skipped). */
  levels?: Partial<Record<StoredLevel, Record<string, unknown>>>;
  /** The `profiles` collection by the level it is stored at: id → record. */
  profiles?: Partial<Record<ProfileHome, Record<string, ProfileRecord>>>;
  /** `#/safe`: built-in only (GAP-SF1). */
  safe?: boolean;
  /** The current qualifiers (scheme, mode) a qualified profile is matched against (L2 H1). */
  qualifiers?: StackQualifiers;
}

/** The current qualifier values: the scheme and mode in use (DESIGN §15.5 "Qualifiers"). */
export interface StackQualifiers {
  scheme?: string;
  mode?: string;
  [name: string]: string | undefined;
}

/**
 * Whether a profile applies under the current qualifiers: an unqualified one always does; a
 * qualified one only when every qualifier it names equals the current value (none given: no).
 */
function qualifiersMatch(
  record: ProfileRecord | undefined,
  current: StackQualifiers = {},
): boolean {
  const wanted = record?.qualifiers;
  if (!isObject(wanted)) return true;
  return Object.entries(wanted).every(([name, value]) => current[name] === value);
}

/** A profile by id, the highest stored copy at or below `atOrBelow` (DESIGN §15.5). */
function findProfile(
  profiles: SettingsStackInput['profiles'],
  id: string,
  atOrBelow: ProfileHome = 'user',
): ProfileRecord | undefined {
  const from = PROFILE_HOMES.indexOf(atOrBelow);
  for (const home of PROFILE_HOMES.slice(from)) {
    const record = profiles?.[home]?.[id];
    if (isObject(record)) return record;
  }
  return undefined;
}

/** The home a found profile is stored at, for resolving its `extends`. */
function homeOf(
  profiles: SettingsStackInput['profiles'],
  id: string,
  atOrBelow: ProfileHome,
): ProfileHome {
  const from = PROFILE_HOMES.indexOf(atOrBelow);
  for (const home of PROFILE_HOMES.slice(from)) {
    if (isObject(profiles?.[home]?.[id])) return home;
  }
  return atOrBelow;
}

/**
 * A profile's `extends` chain, ancestors first, or the warning that skips it: `unknown-profile`
 * or `profile-extends-cycle`. `lookup` finds each id in turn (the settings stack's home-aware
 * lookup, or the theme resolution's flat one).
 */
export function profileChain(
  id: string,
  lookup: (id: string) => ProfileRecord | undefined,
): { chain: { id: string; record: ProfileRecord }[] } | { warning: SettingsWarning } {
  const chain: { id: string; record: ProfileRecord }[] = [];
  const seen: string[] = [];
  let current: string | undefined = id;
  while (current !== undefined) {
    if (seen.includes(current)) {
      return {
        warning: {
          code: 'profile-extends-cycle',
          profile: id,
          message: `profile ${id}: extends cycles through ${[...seen, current].join(' → ')}`,
        },
      };
    }
    seen.push(current);
    const record = lookup(current);
    if (record === undefined) {
      return {
        warning: {
          code: 'unknown-profile',
          profile: current,
          message:
            current === id
              ? `no profile ${id}`
              : `profile ${id}: extends ${current}, which does not exist`,
        },
      };
    }
    chain.unshift({ id: current, record });
    current = typeof record.extends === 'string' ? record.extends : undefined;
  }
  return { chain };
}

/**
 * A profile's settings with its `extends` chain applied (parent first, the child over it), or the
 * warning that skips it: `unknown-profile` or `profile-extends-cycle`.
 */
function profileSettings(
  profiles: SettingsStackInput['profiles'],
  id: string,
): { settings: Record<string, unknown> } | { warning: SettingsWarning } {
  let home: ProfileHome = 'user';
  const found = profileChain(id, (current) => {
    const record = findProfile(profiles, current, home);
    if (record !== undefined) home = homeOf(profiles, current, home);
    return record;
  });
  if ('warning' in found) return found;
  const chain = found.chain.map(({ record }) => (isObject(record.settings) ? record.settings : {}));
  return { settings: Object.assign({}, ...chain) as Record<string, unknown> };
}

/** Whether a profile is a theme profile (a scheme or a density), which the stack doesn't apply. */
export function isThemeProfile(record: ProfileRecord | undefined): boolean {
  return record?.kind === 'scheme' || record?.kind === 'density';
}

/**
 * A scheme's or density's keys that aren't `css-token` settings (chunk 44 S1; review SC-3), in its
 * own `settings` and each of its `variants`: each a warning, `unknown-key` or `not-a-token`. The
 * theme resolution ignores those keys; `trip validate` reports them.
 */
export function themeProfileKeyWarnings(
  registry: SettingsRegistry,
  id: string,
  record: ProfileRecord,
): SettingsWarning[] {
  const out: SettingsWarning[] = [];
  const parts: [string | undefined, unknown][] = [[undefined, record.settings]];
  if (isObject(record.variants)) {
    for (const [mode, part] of Object.entries(record.variants))
      parts.push([`variants/${mode}`, part]);
  }
  const kind = typeof record.kind === 'string' ? record.kind : 'theme profile';
  for (const [at, part] of parts) {
    if (!isObject(part)) continue;
    const where = at === undefined ? `profile ${id}` : `profile ${id}, ${at}`;
    for (const key of Object.keys(part)) {
      const decl = registry.get(key);
      const base = { key, profile: id, ...(at === undefined ? {} : { at }) };
      if (decl === undefined) {
        out.push({ code: 'unknown-key', ...base, message: `${key} (${where}) is not registered` });
      } else if (decl.type !== 'css-token') {
        out.push({
          code: 'not-a-token',
          ...base,
          message: `${key} (${where}) is not a css-token; a ${kind} sets only theme tokens, so it is ignored`,
        });
      }
    }
  }
  return out;
}

/** Whether a stored value at `level` can be used for `key`, or the warning that drops it. */
function admit(
  registry: SettingsRegistry,
  key: string,
  value: unknown,
  level: StoredLevel,
  where: { layer: LayerName; profile?: string },
): SettingsWarning | undefined {
  const decl = registry.get(key);
  const at = where.profile === undefined ? `${where.layer} level` : `profile ${where.profile}`;
  if (decl === undefined) {
    return { code: 'unknown-key', key, ...where, message: `${key} (${at}) is not registered` };
  }
  if (!decl.levels.includes(level)) {
    return {
      code: 'level-not-allowed',
      key,
      ...where,
      message: `${key} can't be set at the ${level} level (${at}); its levels: ${decl.levels.join(', ')}`,
    };
  }
  if (!fits(decl, value)) {
    return {
      code: 'wrong-type',
      key,
      ...where,
      message: `${key} (${at}) is not a valid ${decl.type}`,
    };
  }
  return undefined;
}

const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

export function buildSettingsStack(input: SettingsStackInput): SettingsStack {
  const { registry } = input;
  const warnings: SettingsWarning[] = [];
  const layers: StackLayer[] = [];
  const selectionDecl = registry.get(PROFILES_KEY);
  const builtinSelection = asStrings(selectionDecl?.default);
  const selection: SettingsStack['selection'] = { value: [...builtinSelection] };
  if (input.safe === true) return { registry, layers, warnings, selection };

  // Profiles selected below the user level (built-in default, catalog) sit with the user's.
  let pending: string[] = [...builtinSelection];
  for (const level of STORED) {
    const stored = input.levels?.[level] ?? {};
    const values = new Map<string, Entry>();
    let selected: string[] = [];
    for (const [key, value] of Object.entries(stored)) {
      if (NOT_SETTINGS.has(key)) continue;
      const warning = admit(registry, key, value, level, { layer: level });
      if (warning !== undefined) {
        warnings.push(warning);
        continue;
      }
      if (key === PROFILES_KEY) {
        selected = asStrings(value);
        selection.value.push(...selected);
        selection.layer = level;
        continue;
      }
      values.set(key, { value: structuredClone(value) });
    }
    pending.push(...selected);

    const profileLayer = SELECTING[level];
    if (profileLayer !== undefined) {
      const profileValues = new Map<string, Entry>();
      for (const id of pending) {
        // A scheme or density is the theme resolution's (theme.ts), never a settings layer; its
        // non-token keys are still reported (review SC-3).
        const record = findProfile(input.profiles, id);
        if (record !== undefined && isThemeProfile(record)) {
          for (const w of themeProfileKeyWarnings(registry, id, record)) {
            warnings.push({ ...w, layer: profileLayer });
          }
          continue;
        }
        // Every selected profile is checked (level, keys, extends), qualified or not, so
        // `trip validate` (no current qualifiers) sees them all; only a match contributes values
        // (C23b review F2).
        const applies = qualifiersMatch(findProfile(input.profiles, id), input.qualifiers);
        const found = profileSettings(input.profiles, id);
        if ('warning' in found) {
          warnings.push({ ...found.warning, layer: profileLayer });
          continue;
        }
        for (const [key, value] of Object.entries(found.settings)) {
          if (NOT_SETTINGS.has(key)) continue;
          if (key === PROFILES_KEY) {
            warnings.push({
              code: 'profile-selects-profiles',
              profile: id,
              layer: profileLayer,
              message: `profile ${id} sets ${PROFILES_KEY}; profiles can't select profiles`,
            });
            continue;
          }
          const where = { layer: profileLayer, profile: id };
          const warning = admit(registry, key, value, level, where);
          if (warning !== undefined) {
            warnings.push(warning);
            continue;
          }
          if (applies) profileValues.set(key, { value: structuredClone(value), profile: id });
        }
      }
      layers.push({ layer: profileLayer, values: profileValues });
      pending = [];
    }
    layers.push({ layer: level, values });
  }
  return { registry, layers, warnings, selection };
}

/** A resolved setting: its value and the layer that won (`profile` in a profile layer). */
export interface ResolvedSetting {
  key: string;
  value: unknown;
  layer: LayerName;
  profile?: string;
}

/** The highest layer that sets `key` wins; `undefined` for an unregistered key (design:D156). */
export function resolveSetting(stack: SettingsStack, key: string): ResolvedSetting | undefined {
  const decl = stack.registry.get(key);
  if (decl === undefined) return undefined;
  if (key === PROFILES_KEY) {
    return {
      key,
      value: [...stack.selection.value],
      layer: stack.selection.layer ?? 'built-in',
    };
  }
  for (let i = stack.layers.length - 1; i >= 0; i--) {
    const layer = stack.layers[i];
    const entry = layer?.values.get(key);
    if (layer === undefined || entry === undefined) continue;
    const out: ResolvedSetting = { key, value: structuredClone(entry.value), layer: layer.layer };
    if (entry.profile !== undefined) out.profile = entry.profile;
    return out;
  }
  // No default: the built-in level declares the key and sets no value.
  return { key, value: structuredClone(decl.default), layer: 'built-in' };
}

/**
 * Every registered key's winning value, flat by key (what CEL reads as `settings`; D160). A key
 * with no default that no level sets has no value, so it is left out.
 */
export function resolvedSettings(stack: SettingsStack): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of stack.registry.keys()) {
    const value = resolveSetting(stack, key)?.value;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Whose params a generated setting holds: a scorer's or a View's (DESIGN §15.5; D146, D159). */
export type ParamKind = 'scorer' | 'view';

/** The collection each param kind's records live in. */
export const PARAM_COLLECTIONS: Readonly<Record<ParamKind, string>> = {
  scorer: 'scorers',
  view: 'views',
};

/** A declared param's default: a bare value, or the `default` of `{default, min?, max?}`. */
export function paramDefault(param: unknown): unknown {
  return isObject(param) && Object.hasOwn(param, 'default') ? param['default'] : param;
}

/**
 * The setting type a param's default implies, or undefined: only a JSON scalar (boolean, finite
 * number, string) gives a setting, as only a scalar fits the fold's param-key pattern
 * (`PARAM_FIELDS`; C23a review COR-1).
 */
function typeOf(value: unknown): SettingType | undefined {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  if (typeof value === 'string') return 'string';
  return undefined;
}

/** The settings page the generated param settings go on (DESIGN §15.9; C23a S2). */
export const PARAM_SECTION = 'Stuff To Do';

/**
 * The generated settings of a scorer's or View's `params` (DESIGN §15.5 "Scorers and Views own
 * their parameters"; design:D159): one declaration per param, keyed `<kind>.<name>.<param>`, typed
 * by its default, settable at every level, an advanced setting in the section `Stuff To Do`, group
 * `<Kind>: <title>` (C23a S2), the title being the record's `name` (`title`; its id `name` when
 * none; C23a review UX1); a `{default, min?, max?, description?}` param keeps its range (the
 * slider's) and its own description. Only what the fold's `view.*.*`/`scorer.*.*` pattern takes
 * gives a setting (C23a review COR-1): a plain-id `name` and param, and a scalar default (not
 * null, an array or an object). Register it under the namespace `<kind>.<name>`.
 */
export function paramSettings(
  kind: ParamKind,
  name: string,
  params: Record<string, unknown>,
  title: string = name,
): Record<string, unknown> {
  const fragment: Record<string, unknown> = {};
  if (!isPlainId(name)) return fragment;
  const group = `${kind === 'scorer' ? 'Scorer' : 'View'}: ${title}`;
  for (const [param, declared] of Object.entries(params)) {
    const value = paramDefault(declared);
    const type = typeOf(value);
    if (type === undefined || !isPlainId(param)) continue;
    const decl: Record<string, unknown> = {
      type,
      default: structuredClone(value),
      tier: 'advanced',
      description: `The ${param} param of the ${kind} ${title}.`,
      levels: [...LEVELS],
      section: PARAM_SECTION,
      group,
    };
    if (isObject(declared) && Object.hasOwn(declared, 'default')) {
      for (const bound of ['min', 'max'] as const) {
        if (typeof declared[bound] === 'number') decl[bound] = declared[bound];
      }
      const own = declared['description'];
      if (typeof own === 'string' && own.trim() !== '') decl['description'] = own;
    }
    fragment[`${kind}.${name}.${param}`] = decl;
  }
  return fragment;
}

/** Each param's resolved value through the stack, its default where the key isn't registered. */
export function paramValues(
  stack: SettingsStack,
  kind: ParamKind,
  name: string,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [param, declared] of Object.entries(params)) {
    const resolved = resolveSetting(stack, `${kind}.${name}.${param}`);
    out[param] = resolved === undefined ? structuredClone(paramDefault(declared)) : resolved.value;
  }
  return out;
}

/** The `<kind>.<name>` namespace and fragment of each record with `params`, in record order. */
export function paramFragments(
  kind: ParamKind,
  records: Record<string, unknown>,
): { namespace: string; id: string; fragment: Record<string, unknown> }[] {
  const out: { namespace: string; id: string; fragment: Record<string, unknown> }[] = [];
  for (const [id, record] of Object.entries(records)) {
    if (id === '$schema' || !isObject(record) || !isObject(record['params'])) continue;
    const name = record['name'];
    const title = typeof name === 'string' && name.trim() !== '' ? name : id;
    const fragment = paramSettings(kind, id, record['params'], title);
    if (Object.keys(fragment).length > 0) out.push({ namespace: `${kind}.${id}`, id, fragment });
  }
  return out;
}

/**
 * A copy of `base` with the generated settings of `records`' Views and scorers (catalog or user
 * records, say): a record's params replace those of the same-ID record in `base`, since its record
 * replaces that one. A fragment that can't register is left out.
 */
export function withParamSettings(
  base: SettingsRegistry,
  records: Partial<Record<ParamKind, Record<string, unknown>>>,
): SettingsRegistry {
  const replaced = new Set<string>();
  for (const kind of Object.keys(records) as ParamKind[]) {
    for (const id of Object.keys(records[kind] ?? {})) replaced.add(`${kind}.${id}`);
  }
  const out = createSettingsRegistry();
  for (const key of base.keys()) {
    const decl = base.get(key);
    if (decl === undefined || replaced.has(decl.namespace)) continue;
    const raw: Record<string, unknown> = { ...decl };
    delete raw['key'];
    delete raw['namespace'];
    out.registerSettings(decl.namespace, { [key]: raw });
  }
  for (const kind of Object.keys(records) as ParamKind[]) {
    for (const { namespace, fragment } of paramFragments(kind, records[kind] ?? {})) {
      try {
        out.registerSettings(namespace, fragment);
      } catch (e) {
        if (!(e instanceof SettingsError)) throw e;
      }
    }
  }
  return out;
}

/** One problem with a proposed change. */
export interface SettingsProblem {
  code: 'unknown-key' | 'level-not-allowed' | 'wrong-type' | 'out-of-range';
  key: string;
  message: string;
}

/** A declaration's numeric `min`/`max`, where it has them. */
function boundsOf(decl: SettingDeclaration): { min?: number; max?: number } {
  const out: { min?: number; max?: number } = {};
  if (typeof decl['min'] === 'number') out.min = decl['min'];
  if (typeof decl['max'] === 'number') out.max = decl['max'];
  return out;
}

/** Whether a number falls outside its declaration's `min`/`max` (C23a review COR-4). */
function outOfRange(decl: SettingDeclaration, value: unknown): boolean {
  if (typeof value !== 'number') return false;
  const { min, max } = boundsOf(decl);
  return (min !== undefined && value < min) || (max !== undefined && value > max);
}

/** ` from 1 to 5`, ` of at least 1` or ` of at most 5`. */
function rangeText(decl: SettingDeclaration): string {
  const { min, max } = boundsOf(decl);
  if (min !== undefined && max !== undefined) return ` from ${String(min)} to ${String(max)}`;
  return min !== undefined ? ` of at least ${String(min)}` : ` of at most ${String(max)}`;
}

/**
 * Checks a set of `key: value` changes at one level (the raw-JSON editor, `trip settings set`;
 * S5): one problem per bad key, none for the good ones.
 */
export function validateSettingsChange(
  registry: SettingsRegistry,
  level: Level,
  changes: Record<string, unknown>,
): SettingsProblem[] {
  const problems: SettingsProblem[] = [];
  for (const [key, value] of Object.entries(changes)) {
    if (NOT_SETTINGS.has(key)) continue;
    const decl = registry.get(key);
    if (decl === undefined) {
      problems.push({ code: 'unknown-key', key, message: `${key} is not a registered setting` });
    } else if (!decl.levels.includes(level)) {
      problems.push({
        code: 'level-not-allowed',
        key,
        message: `${key} can't be set at the ${level} level; its levels: ${decl.levels.join(', ')}`,
      });
    } else if (!fits(decl, value)) {
      const allowed = decl.enum === undefined ? '' : ` (one of ${JSON.stringify(decl.enum)})`;
      const what = decl.format === 'iana-zone' ? 'an IANA time zone' : `a ${decl.type}${allowed}`;
      problems.push({
        code: 'wrong-type',
        key,
        message: `${key} takes ${what}, not ${JSON.stringify(value)}`,
      });
    } else if (outOfRange(decl, value)) {
      problems.push({
        code: 'out-of-range',
        key,
        message: `${key} takes a number${rangeText(decl)}, not ${JSON.stringify(value)}`,
      });
    }
  }
  return problems;
}

/**
 * The data-independent registrations of the generated param keys (C23b-05; C23a S7): any
 * `view.<name>.<param>` or `scorer.<name>.<param>`, each a plain id, holding a JSON scalar. So the
 * fold accepts a param key whatever Views and scorers a device has loaded, and devices converge;
 * the typed check is `validateSettingsChange` against the param-extended registry.
 */
export const PARAM_FIELDS: readonly FieldRegistration[] = Object.freeze(
  (Object.keys(PARAM_COLLECTIONS) as ParamKind[]).map((kind): FieldRegistration => ({
    collection: 'settings',
    field: `${kind}.*.*`,
    type: 'scalar',
    policy: 'lww',
    kind: 'editable',
  })),
);

/**
 * The stale-key registration (C23a review COR-2; S5; DESIGN §15.5 V5): an `unset` of any plain
 * settings key (plain ids joined by `.`) in the user settings file, registered or not, so a key no
 * fragment declares any more can be removed. Data-independent, so devices converge; a `set` of an
 * unknown key still finds no registration (`unknown-field`), and a registered key's own
 * registration wins over this one.
 */
export const STALE_SETTING_FIELD: FieldRegistration = Object.freeze({
  collection: 'settings',
  field: '**',
  type: 'scalar',
  policy: 'lww',
  kind: 'editable',
  unsetOnly: true,
  file: 'user',
});

/**
 * The editable-field registrations of the settings: one per key whose `levels` include `user`,
 * in collection `settings`, typed from its fragment (GAP-S1), then the param-key patterns
 * (`PARAM_FIELDS`) and the stale-key unset (`STALE_SETTING_FIELD`). The fold takes them beside
 * `EDITABLE_FIELDS`.
 */
export function settingsFields(registry: SettingsRegistry): FieldRegistration[] {
  return [
    ...registry
      .keys()
      .map((key) => registry.get(key))
      .filter((d): d is SettingDeclaration => d !== undefined && d.levels.includes('user'))
      .map(fieldFor),
    ...PARAM_FIELDS,
    STALE_SETTING_FIELD,
  ];
}
