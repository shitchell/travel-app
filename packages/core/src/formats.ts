/**
 * The restricted dialect's fixed format list (residue R3-02; design:D98). The checks are
 * `ajv-formats`' full-mode definitions, which `createAjv` adds for exactly these names (residue
 * R3-11), so the standalone validators `require` them from `ajv-formats/dist/formats` and the
 * build bundles them (DESIGN §9).
 */

export type FormatName = 'date' | 'time' | 'date-time' | 'uri';

/** The four formats a schema may name: the dialect lint and `createAjv` both read this list. */
export const FORMAT_NAMES: readonly FormatName[] = Object.freeze([
  'date',
  'time',
  'date-time',
  'uri',
]);
