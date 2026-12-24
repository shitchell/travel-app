/**
 * `trip-drive` targets (BUILD 5.3): an ARIA role and an exact accessible name, nothing else. A
 * control that can't be found that way is an accessibility bug, so CSS selectors and test ids are
 * refused rather than resolved. A target may be scoped to a landmark with `in`, itself a role and
 * an exact name (chunk 47: the Menu's "Stuff To Do" page link vs Settings' "Stuff To Do" section
 * link, which go to two places).
 */

export interface Target {
  role: string;
  name: string;
  /** The landmark (or other named container) the target is looked for in. */
  in?: { role: string; name: string };
}

/** `{role, name}` with two non-empty strings, else the reason it is not. */
function roleName(v: unknown): { role: string; name: string } | string {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'not an object';
  const { role, name } = v as Record<string, unknown>;
  if (typeof role !== 'string' || role === '' || typeof name !== 'string' || name === '') {
    return 'role and name must be non-empty strings';
  }
  return { role, name };
}

/**
 * Returns `target` when it is exactly `{role, name}` (two non-empty strings), optionally with
 * `in: {role, name}`; throws otherwise.
 */
export function checkTarget(target: unknown): Target {
  const bad = (why: string): Error =>
    new Error(
      `a target is { role, name } (an ARIA role and an exact accessible name), optionally with in: { role, name }, only; ${why}: ${JSON.stringify(target)}`,
    );
  if (typeof target !== 'object' || target === null || Array.isArray(target)) {
    throw bad('not an object');
  }
  const keys = Object.keys(target)
    .filter((k) => k !== 'in')
    .sort();
  if (keys.length !== 2 || keys[0] !== 'name' || keys[1] !== 'role') {
    throw bad('it must have exactly the keys role and name (and optionally in)');
  }
  const own = roleName(target);
  if (typeof own === 'string') throw bad(own);
  const scope = (target as Record<string, unknown>)['in'];
  if (scope === undefined) return own;
  const inKeys = typeof scope === 'object' && scope !== null ? Object.keys(scope).sort() : [];
  if (inKeys.length !== 2 || inKeys[0] !== 'name' || inKeys[1] !== 'role') {
    throw bad('in must have exactly the keys role and name');
  }
  const within = roleName(scope);
  if (typeof within === 'string') throw bad(`in: ${within}`);
  return { ...own, in: within };
}

/** `button "Go"` (or `link "Go" in navigation "Menu"`): how a target is named in errors and reports. */
export function describeTarget(target: unknown): string {
  if (typeof target === 'object' && target !== null) {
    const { role, name, in: scope } = target as Record<string, unknown>;
    if (typeof role === 'string' && typeof name === 'string') {
      const where = scope === undefined ? '' : ` in ${describeTarget(scope)}`;
      return `${role} "${name}"${where}`;
    }
  }
  const json = JSON.stringify(target) as string | undefined;
  return json ?? String(target);
}
