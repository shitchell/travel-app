/**
 * The first-run guide's token link (chunk 25, issue #25, spec Part C.1; ruling R5): GitHub's
 * fine-grained token form, opened with the token's name, the longest expiry (366 days, fewest
 * re-pairs) and repository contents read and write filled in. `target_name`, the resource owner,
 * is set only when the deployment's config names the data repo. The not-paired shell carries it
 * (`host/view.ts`).
 */

import { isIanaZone } from '@trip/core';
import { SETTINGS_TARGET } from './settings-raw.js';
import type { SettingIntent } from './settings-raw.js';

const TOKEN_FORM = 'https://github.com/settings/personal-access-tokens/new';

/** GitHub's new fine-grained token form for the data repo (`repo` from config, when it names one). */
export function tokenLink(repo?: { owner: string; repo: string }): string {
  const params = new URLSearchParams({
    name: 'Trip app',
    description: 'For the Trip app. Under Repository access, pick only your trip data repository.',
    expires_in: '366',
    contents: 'write',
  });
  if (repo !== undefined) params.set('target_name', repo.owner);
  return `${TOKEN_FORM}?${params.toString()}`;
}

// ---------- the first-run page (chunk 46 S2; DESIGN §15.7; design:D164) ----------

/** The host-built first-run page (`#/p/first-run`), shown once after pairing on screen. */
export const FIRST_RUN_PAGE = 'first-run';
export const FIRST_RUN_HASH = `#/p/${FIRST_RUN_PAGE}`;
/** The device kv key that marks the first-run page done (or skipped). */
export const FIRST_RUN_KV = 'firstRun';
const HOME_TZ = 'calendar.home_tz';

/** Where the pairing screen's `finish` goes: the first-run page until the device kv marks it done. */
export function afterPairingHash(firstRun: unknown): string {
  return firstRun === 'done' ? '#/' : FIRST_RUN_HASH;
}

/** The home time zone field's prefill: the resolved `calendar.home_tz` when set, else the device zone. */
export function homeTzPrefill(resolved: unknown, deviceZone: string): string {
  return typeof resolved === 'string' && resolved !== '' ? resolved : deviceZone;
}

/**
 * The home time zone field at Done: its value, whether the user edited it, and whether any level
 * (catalog, trip, user) resolves `calendar.home_tz`.
 */
export interface HomeTzField {
  value: string;
  edited: boolean;
  resolved: boolean;
}

export type FirstRunResult = { ok: true } | { ok: false; error: string };

export interface FirstRunDeps {
  /** The app's `applySettings`: one batch, resolving to its problems (none: written). */
  apply(intents: SettingIntent[]): Promise<string[]>;
  setKv(key: string, value: unknown): Promise<void>;
  go(hash: string): void;
}

/**
 * The page's two exits. Done writes `calendar.home_tz` only when no level resolves it or
 * the field was edited ("first run is the only time a machine fills it in, and only when it's
 * unset"); an invalid zone, or a batch `apply` refuses, is refused inline with nothing marked.
 */
export function firstRunActions(deps: FirstRunDeps): {
  done(field: HomeTzField): Promise<FirstRunResult>;
  skip(): Promise<void>;
} {
  const finish = async (): Promise<void> => {
    await deps.setKv(FIRST_RUN_KV, 'done');
    deps.go('#/');
  };
  return {
    async done(field) {
      const write = !field.resolved || field.edited;
      if (write) {
        if (!isIanaZone(field.value)) {
          const shown = field.value.trim() === '' ? 'An empty value' : `"${field.value}"`;
          return {
            ok: false,
            error: `${shown} is not a time zone this device knows (for example Europe/Lisbon).`,
          };
        }
        const problems = await deps.apply([
          {
            target: {
              collection: SETTINGS_TARGET.collection,
              key: { file: SETTINGS_TARGET.key.file },
            },
            field: HOME_TZ,
            op: 'set',
            value: field.value,
          },
        ]);
        if (problems.length > 0) return { ok: false, error: problems.join('; ') };
      }
      await finish();
      return { ok: true };
    },
    skip: finish,
  };
}
