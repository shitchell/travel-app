/**
 * `trip-drive` targets (BUILD 5.3): an ARIA role and an exact accessible name, nothing else. A
 * control that can't be found that way is an accessibility bug, so CSS selectors and test ids are
 * refused rather than resolved.
 */

export interface Target {
  role: string;
  name: string;
}

/** Returns `target` when it is exactly `{role, name}` (two non-empty strings); throws otherwise. */
export function checkTarget(target: unknown): Target {
  const bad = (why: string): Error =>
    new Error(
      `a target is { role, name } (an ARIA role and an exact accessible name) only; ${why}: ${JSON.stringify(target)}`,
    );
  if (typeof target !== 'object' || target === null || Array.isArray(target)) {
    throw bad('not an object');
  }
  const keys = Object.keys(target).sort();
  if (keys.length !== 2 || keys[0] !== 'name' || keys[1] !== 'role') {
    throw bad('it must have exactly the keys role and name');
  }
  const { role, name } = target as Record<string, unknown>;
  if (typeof role !== 'string' || role === '' || typeof name !== 'string' || name === '') {
    throw bad('role and name must be non-empty strings');
  }
  return { role, name };
}

/** `button "Go"`: how a target is named in errors and journey reports. */
export function describeTarget(target: unknown): string {
  if (typeof target === 'object' && target !== null) {
    const { role, name } = target as Record<string, unknown>;
    if (typeof role === 'string' && typeof name === 'string') return `${role} "${name}"`;
  }
  const json = JSON.stringify(target) as string | undefined;
  return json ?? String(target);
}
