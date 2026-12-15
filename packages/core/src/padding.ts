/**
 * Padding to size steps (plan v0.2 C19; DESIGN §10 "Padding steps", §10.2 relay row, §12.5;
 * residue R7-02; design:D113). Every relay payload, the retained bundle and each op, is padded
 * before encryption so the broker sees only which step it falls in.
 *
 * - Steps are powers of two in **wire** bytes (padded plaintext + AES-GCM's 28 bytes); the
 *   smallest is `OP_STEP`, the one stated op constant, so every op up to `OP_STEP - 32` bytes is
 *   the same size on the wire.
 * - Encoding: a 4-byte big-endian payload length, the payload, then zeros up to `step - 28`, so
 *   the ciphertext is exactly the step. The receiver reads the length and slices; a length past
 *   the buffer is refused.
 *
 * Pure, no `node:` imports (`travel-app:P24`). `paddedSize` is what `trip build` and `trip push`
 * check the bundle budget on (R7-02 (b); plan D2-22).
 */

/** The op step, and the smallest step: 1024 wire bytes (R7-02). */
export const OP_STEP = 1024;
/** AES-GCM's fixed overhead on the wire: a 12-byte IV and a 16-byte tag (spike 4). */
export const WIRE_OVERHEAD = 28;
/** The padding's length prefix: 4 bytes, big-endian. */
const LENGTH_BYTES = 4;

/** The wire size (a step) a payload of `bytes` lands on once padded and encrypted. */
export function paddedSize(bytes: number): number {
  if (!Number.isInteger(bytes) || bytes < 0) {
    throw new RangeError(`paddedSize: ${String(bytes)} is not a byte count`);
  }
  const need = bytes + LENGTH_BYTES + WIRE_OVERHEAD;
  let step = OP_STEP;
  while (step < need) step *= 2;
  return step;
}

/** The padded plaintext: length prefix, payload, zeros to `paddedSize(n) - 28`. */
export function padPayload(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(paddedSize(payload.length) - WIRE_OVERHEAD);
  new DataView(out.buffer).setUint32(0, payload.length, false);
  out.set(payload, LENGTH_BYTES);
  return out;
}

/** The payload inside a padded plaintext; throws when the prefix is missing or runs past the end. */
export function unpadPayload(padded: Uint8Array): Uint8Array {
  if (padded.length < LENGTH_BYTES) {
    throw new Error('unpad: the padded payload is shorter than its length prefix');
  }
  const length = new DataView(padded.buffer, padded.byteOffset, padded.byteLength).getUint32(
    0,
    false,
  );
  if (length > padded.length - LENGTH_BYTES) {
    throw new Error('unpad: the length prefix runs past the padded payload');
  }
  return padded.slice(LENGTH_BYTES, LENGTH_BYTES + length);
}
