/**
 * Room crypto (plan v0.2 C19; DESIGN §12.4 "Topics derive from the room", §12.5; design:D117).
 *
 * AES-256-GCM with the join code's room key, on `globalThis.crypto.subtle`: Web Crypto in the
 * browser, node:crypto's webcrypto in Node, so one module serves app and CLI with no `node:`
 * import (`travel-app:P24`). Each message takes a random 96-bit IV; the associated data is the
 * UTF-8 topic, so a ciphertext replayed on another topic (another room, or a bundle as an op)
 * fails. Wire = IV (12) ‖ ciphertext ‖ tag (16), binary, so it is the plaintext + 28 bytes.
 * `sealPayload` / `openPayload` pad to the size steps first (`padding.ts`; DESIGN §12.5).
 */
import { WIRE_OVERHEAD, padPayload, unpadPayload } from './padding.js';

const IV_BYTES = 12;
const KEY_BYTES = 32;

function subtle(): SubtleCrypto {
  const c = globalThis.crypto as Crypto | undefined;
  const s = c?.subtle;
  if (s === undefined) throw new Error('room crypto: Web Crypto (crypto.subtle) is unavailable');
  return s;
}

/** A base64url string's bytes; throws (never echoing the value) when it isn't base64url. */
function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('room crypto: the key is not base64url');
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function importKey(key: string): Promise<CryptoKey> {
  const raw = fromBase64url(key);
  if (raw.length !== KEY_BYTES) throw new Error('room crypto: the key is not 32 bytes');
  return subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

const topicData = (topic: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(new TextEncoder().encode(topic));

/** Encrypts `plaintext` for `topic`: IV ‖ ciphertext ‖ tag. */
export async function encryptPayload(
  key: string,
  topic: string,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const cryptoKey = await importKey(key);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(
    await subtle().encrypt(
      { name: 'AES-GCM', iv, additionalData: topicData(topic), tagLength: 128 },
      cryptoKey,
      Uint8Array.from(plaintext),
    ),
  );
  const wire = new Uint8Array(IV_BYTES + sealed.length);
  wire.set(iv, 0);
  wire.set(sealed, IV_BYTES);
  return wire;
}

/** Decrypts a wire for `topic`; rejects on a short wire, a wrong key, topic or tampered byte. */
export async function decryptPayload(
  key: string,
  topic: string,
  wire: Uint8Array,
): Promise<Uint8Array> {
  if (wire.length < WIRE_OVERHEAD) {
    throw new Error('room crypto: the wire is shorter than an IV and a tag');
  }
  const cryptoKey = await importKey(key);
  try {
    return new Uint8Array(
      await subtle().decrypt(
        {
          name: 'AES-GCM',
          iv: wire.slice(0, IV_BYTES),
          additionalData: topicData(topic),
          tagLength: 128,
        },
        cryptoKey,
        wire.slice(IV_BYTES),
      ),
    );
  } catch {
    throw new Error('room crypto: the payload does not decrypt for this key and topic');
  }
}

/** Pads `payload` to its size step, then encrypts it: the wire is exactly the step. */
export async function sealPayload(
  key: string,
  topic: string,
  payload: Uint8Array,
): Promise<Uint8Array> {
  return encryptPayload(key, topic, padPayload(payload));
}

/** Decrypts a sealed wire, then strips its padding. */
export async function openPayload(
  key: string,
  topic: string,
  wire: Uint8Array,
): Promise<Uint8Array> {
  return unpadPayload(await decryptPayload(key, topic, wire));
}
