/**
 * Room crypto (plan v0.2 C19; DESIGN §12.4 "Topics derive from the room", §10 "Bundle size";
 * design:D117; spec `.ai/reports/35-join-code-crypto-spec.md` H2, H3).
 *
 *   encryptPayload(key, topic, plaintext) -> Promise<wire>
 *   decryptPayload(key, topic, wire) -> Promise<plaintext>, rejects on any failure
 *   sealPayload(key, topic, bytes) -> Promise<wire>   (padPayload, then encrypt)
 *   openPayload(key, topic, wire) -> Promise<bytes>   (decrypt, then unpadPayload)
 *
 * `key` is the join code's base64url AES-256 key (32 bytes). AES-256-GCM on
 * `globalThis.crypto.subtle`, a random 96-bit IV per message, associated data = the UTF-8 topic,
 * wire = IV (12) ‖ ciphertext ‖ tag (16). The cross-runtime cases decrypt and encrypt with
 * `node:crypto` directly.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';

type Crypt = (key: string, topic: string, bytes: Uint8Array) => Promise<Uint8Array>;

const exported = (name: string): unknown => {
  const value = (core as Record<string, unknown>)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
};
const encryptPayload: Crypt = (k, t, b) => (exported('encryptPayload') as Crypt)(k, t, b);
const decryptPayload: Crypt = (k, t, b) => (exported('decryptPayload') as Crypt)(k, t, b);
const sealPayload: Crypt = (k, t, b) => (exported('sealPayload') as Crypt)(k, t, b);
const openPayload: Crypt = (k, t, b) => (exported('openPayload') as Crypt)(k, t, b);
const paddedSize = (n: number): number => (exported('paddedSize') as (b: number) => number)(n);

const KEY_BYTES = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
const KEY = KEY_BYTES.toString('base64url');
const OTHER_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => 200 - i)).toString('base64url');
const ROOM = Buffer.from(Array.from({ length: 16 }, (_, i) => i + 17)).toString('base64url');
const BUNDLE_TOPIC = `trip/${ROOM}/bundle`;
const OPS_TOPIC = `trip/${ROOM}/ops`;

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const PLAIN = text('{"v":1,"id":"01JE00000000000000000000001","field":"done","value":true}');

describe('encryptPayload / decryptPayload (H2)', () => {
  it('round-trips a payload on its topic', async () => {
    const wire = await encryptPayload(KEY, OPS_TOPIC, PLAIN);
    expect(await decryptPayload(KEY, OPS_TOPIC, wire)).toEqual(PLAIN);
  });

  it('round-trips an empty payload', async () => {
    const wire = await encryptPayload(KEY, OPS_TOPIC, new Uint8Array(0));
    expect((await decryptPayload(KEY, OPS_TOPIC, wire)).length).toBe(0);
  });

  it('the wire is the plaintext length + 28 (12-byte IV, 16-byte tag)', async () => {
    for (const n of [0, 1, 996, 2020]) {
      const wire = await encryptPayload(KEY, OPS_TOPIC, new Uint8Array(n));
      expect(wire.length).toBe(n + 28);
    }
  });

  it('the ciphertext does not carry the plaintext', async () => {
    const wire = await encryptPayload(KEY, OPS_TOPIC, PLAIN);
    expect(Buffer.from(wire).includes(Buffer.from(PLAIN))).toBe(false);
  });
});

describe('across runtimes: core and node:crypto aes-256-gcm agree (H2; DESIGN §12.4)', () => {
  it("node:crypto decrypts core's wire (IV ‖ ciphertext ‖ tag, AAD = the UTF-8 topic)", async () => {
    const wire = Buffer.from(await encryptPayload(KEY, BUNDLE_TOPIC, PLAIN));
    const iv = wire.subarray(0, 12);
    const tag = wire.subarray(wire.length - 16);
    const body = wire.subarray(12, wire.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', KEY_BYTES, iv);
    decipher.setAAD(Buffer.from(BUNDLE_TOPIC, 'utf8'));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(body), decipher.final()]);
    expect(new Uint8Array(plain)).toEqual(PLAIN);
  });

  it("core decrypts node:crypto's wire", async () => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', KEY_BYTES, iv);
    cipher.setAAD(Buffer.from(BUNDLE_TOPIC, 'utf8'));
    const body = Buffer.concat([cipher.update(PLAIN), cipher.final()]);
    const wire = new Uint8Array(Buffer.concat([iv, body, cipher.getAuthTag()]));
    expect(await decryptPayload(KEY, BUNDLE_TOPIC, wire)).toEqual(PLAIN);
  });
});

describe('decryptPayload: denials (H2; design:D117)', () => {
  it('a ciphertext replayed on another topic of the same room fails (bundle replayed as ops)', async () => {
    const wire = await encryptPayload(KEY, BUNDLE_TOPIC, PLAIN);
    await expect(decryptPayload(KEY, OPS_TOPIC, wire)).rejects.toThrow();
  });

  it("a ciphertext replayed on another room's topic fails", async () => {
    const wire = await encryptPayload(KEY, OPS_TOPIC, PLAIN);
    await expect(decryptPayload(KEY, `trip/${'A'.repeat(22)}/ops`, wire)).rejects.toThrow();
  });

  it('a wrong key fails', async () => {
    const wire = await encryptPayload(KEY, OPS_TOPIC, PLAIN);
    await expect(decryptPayload(OTHER_KEY, OPS_TOPIC, wire)).rejects.toThrow();
  });

  it('a tampered tag fails', async () => {
    const wire = await encryptPayload(KEY, OPS_TOPIC, PLAIN);
    wire[wire.length - 1] = (wire[wire.length - 1] ?? 0) ^ 0x01;
    await expect(decryptPayload(KEY, OPS_TOPIC, wire)).rejects.toThrow();
  });

  it('a tampered ciphertext byte fails', async () => {
    const wire = await encryptPayload(KEY, OPS_TOPIC, PLAIN);
    wire[12] = (wire[12] ?? 0) ^ 0x01;
    await expect(decryptPayload(KEY, OPS_TOPIC, wire)).rejects.toThrow();
  });

  it('a wire shorter than IV + tag (28 bytes) fails', async () => {
    await expect(decryptPayload(KEY, OPS_TOPIC, new Uint8Array(27))).rejects.toThrow();
  });
});

describe('IVs: random per message (H2; lens PR-06)', () => {
  it('1000 encryptions of the same payload under one key carry 1000 distinct IVs', async () => {
    const N = 1000;
    const ivs = new Set<string>();
    for (let i = 0; i < N; i++) {
      const wire = await encryptPayload(KEY, OPS_TOPIC, PLAIN);
      ivs.add(Buffer.from(wire.subarray(0, 12)).toString('hex'));
    }
    expect(ivs.size).toBe(N);
  });
});

describe('sealPayload / openPayload: padded, then encrypted (H3; DESIGN §12.5)', () => {
  it('round-trips a payload', async () => {
    const wire = await sealPayload(KEY, OPS_TOPIC, PLAIN);
    expect(await openPayload(KEY, OPS_TOPIC, wire)).toEqual(PLAIN);
  });

  it('the wire is exactly the step: 992 bytes -> 1024, 993 -> 2048', async () => {
    expect((await sealPayload(KEY, OPS_TOPIC, new Uint8Array(992))).length).toBe(1024);
    expect((await sealPayload(KEY, OPS_TOPIC, new Uint8Array(993))).length).toBe(2048);
  });

  it('the wire length is paddedSize(bytes) for every size tried', async () => {
    for (const n of [0, 300, 992, 993, 3000]) {
      expect((await sealPayload(KEY, OPS_TOPIC, new Uint8Array(n))).length).toBe(paddedSize(n));
    }
  });

  it('two payloads of different sizes within one step are the same size on the wire', async () => {
    const a = await sealPayload(KEY, OPS_TOPIC, new Uint8Array(321));
    const b = await sealPayload(KEY, OPS_TOPIC, new Uint8Array(368));
    expect(a.length).toBe(b.length);
  });

  it('opening on another topic fails', async () => {
    const wire = await sealPayload(KEY, BUNDLE_TOPIC, PLAIN);
    await expect(openPayload(KEY, OPS_TOPIC, wire)).rejects.toThrow();
  });
});
