/**
 * The PAT QR payload (plan v0.1 C15; DESIGN §11.4 "PAT handoff"; design:D109): `trippat1:` + raw
 * JSON `{v: 1, token, expires}`, `expires` the token's expiry date (`YYYY-MM-DD`) or `null`. Pure,
 * so the CLI's encoder and the app's pairing screen share it (travel-app:P24). A token is 1-255
 * visible ASCII characters (SEC-1). A refusal's reason never carries the token.
 */

/** The payload's prefix; its digit is the payload version. */
export const PAT_PAYLOAD_PREFIX = 'trippat1:';

export interface PatPayload {
  v: 1;
  token: string;
  expires: string | null;
}

export type PatPayloadDecoded = { ok: true; payload: PatPayload } | { ok: false; reason: string };

/** Whether `value` is a real calendar date written `YYYY-MM-DD`. */
export function isPatExpiryDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (m === null) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The QR text for a PAT: the prefix and the raw JSON, `expires` always written (`null` for none). */
export function encodePatPayload(input: { token: string; expires: string | null }): string {
  const body: PatPayload = { v: 1, token: input.token, expires: input.expires };
  return `${PAT_PAYLOAD_PREFIX}${JSON.stringify(body)}`;
}

/** The longest token the payload carries. */
export const PAT_TOKEN_MAX_LENGTH = 255;

/**
 * Whether `token` can be a PAT: 1-255 visible ASCII characters (0x21-0x7e), so no whitespace,
 * line break or control character reaches an `Authorization` header (SEC-1). The CLI checks
 * stdin with it; the decoder refuses a payload whose token fails it.
 */
export function isPatToken(token: string): boolean {
  return token.length <= PAT_TOKEN_MAX_LENGTH && /^[\x21-\x7e]+$/.test(token);
}

/** Why a token fails {@link isPatToken}; never the token itself. */
export const PAT_TOKEN_RULE = `the token must be 1-${String(PAT_TOKEN_MAX_LENGTH)} visible ASCII characters, with no whitespace`;

const refuse = (reason: string): PatPayloadDecoded => ({ ok: false, reason });

/** Reads a scanned or pasted payload; refuses anything but an exact v1 payload. */
export function decodePatPayload(text: string): PatPayloadDecoded {
  if (!text.startsWith(PAT_PAYLOAD_PREFIX)) {
    return refuse(`not a PAT payload: it must start with ${PAT_PAYLOAD_PREFIX}`);
  }
  let body: unknown;
  try {
    body = JSON.parse(text.slice(PAT_PAYLOAD_PREFIX.length));
  } catch {
    return refuse('the payload after the prefix is not JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return refuse('the payload after the prefix is not a JSON object');
  }
  const doc = body as Record<string, unknown>;
  if (doc['v'] !== 1) return refuse('unsupported payload version: v must be 1');
  const token = doc['token'];
  if (typeof token !== 'string' || token.length === 0) {
    return refuse('the payload has no token string');
  }
  if (!isPatToken(token)) return refuse(PAT_TOKEN_RULE);
  if (!Object.hasOwn(doc, 'expires')) return refuse('the payload has no expires field');
  const expires = doc['expires'];
  if (expires !== null && (typeof expires !== 'string' || !isPatExpiryDate(expires))) {
    return refuse('expires must be a YYYY-MM-DD date or null');
  }
  return { ok: true, payload: { v: 1, token, expires } };
}
