/**
 * The one registry of `x-*` schema keywords (residue R3-03; DESIGN §2.1, §2.2, §9). Ajv's
 * `addKeyword` and the restricted-dialect lint both read this registry, so they can't disagree
 * about what is registered or what value each takes. Each is an annotation: it carries a string
 * and validates nothing itself.
 *
 * - `x-ref`: a reference field's target type (DESIGN §2.2); checked by the reference pass (C3).
 * - `x-visibility`: the privacy class, `private | shareable | public` (DESIGN §2.1, §19).
 * - `x-cel`: the string is a CEL expression; the value lists the accepted result types,
 *   `|`-separated (DESIGN §7; residue C5-10); checked by the CEL-types check (C5).
 */

/** Each registered keyword with the JSON Schema its own value must satisfy. */
export const X_KEYWORD_RULES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  'x-ref': { type: 'string' },
  'x-visibility': { type: 'string', enum: ['private', 'shareable', 'public'] },
  'x-cel': {
    type: 'string',
    pattern: '^[A-Za-z_][A-Za-z0-9_.]*(\\|[A-Za-z_][A-Za-z0-9_.]*)*$',
  },
};

export const REGISTERED_X_KEYWORDS: readonly string[] = Object.keys(X_KEYWORD_RULES);
