/**
 * Padding to size steps (plan v0.2 C19; DESIGN §10 "Padding steps", §10.2 relay row, §12.5;
 * residue R7-02; spec `.ai/reports/35-join-code-crypto-spec.md` H3, H4).
 *
 *   OP_STEP = 1024              the one stated op step, and the smallest step (wire bytes)
 *   WIRE_OVERHEAD = 28          AES-GCM's 12-byte IV + 16-byte tag
 *   paddedSize(bytes) -> wire   the step a payload of `bytes` lands on: the smallest power of two
 *                               >= OP_STEP with 4 + bytes + 28 <= step
 *   padPayload(bytes) -> padded 4-byte big-endian length, the payload, zeros to step - 28
 *   unpadPayload(padded) -> the payload; throws on a length prefix past the buffer
 *
 * Expected sizes are written by hand.
 */
import { describe, expect, it } from 'vitest';
import * as core from './index.js';

const exported = (name: string): unknown => {
  const value = (core as Record<string, unknown>)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
};
const paddedSize = (bytes: number): number =>
  (exported('paddedSize') as (b: number) => number)(bytes);
const padPayload = (bytes: Uint8Array): Uint8Array =>
  (exported('padPayload') as (b: Uint8Array) => Uint8Array)(bytes);
const unpadPayload = (padded: Uint8Array): Uint8Array =>
  (exported('unpadPayload') as (b: Uint8Array) => Uint8Array)(padded);

/** `n` bytes of a non-zero pattern, so zero fill can't pass for payload. */
const payload = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i % 251) + 1);
const isPowerOfTwo = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;

describe('the step constants (R7-02)', () => {
  it('OP_STEP is 1024 wire bytes', () => {
    expect(exported('OP_STEP')).toBe(1024);
  });

  it('WIRE_OVERHEAD is 28 bytes (12-byte IV, 16-byte tag)', () => {
    expect(exported('WIRE_OVERHEAD')).toBe(28);
  });
});

describe('paddedSize: the steps (H3)', () => {
  it('OP_STEP is the smallest step: an empty and a 1-byte payload both land on 1024', () => {
    expect(paddedSize(0)).toBe(1024);
    expect(paddedSize(1)).toBe(1024);
  });

  it('the op boundary: 1024 - 32 = 992 bytes still lands on 1024', () => {
    expect(paddedSize(992)).toBe(1024);
  });

  it('the op boundary: 1024 - 31 = 993 bytes goes to the next step, 2048', () => {
    expect(paddedSize(993)).toBe(2048);
  });

  it('above OP_STEP the steps are powers of two: 2016 -> 2048, 2017 -> 4096', () => {
    expect(paddedSize(2016)).toBe(2048);
    expect(paddedSize(2017)).toBe(4096);
  });

  it('the bundle boundary: 8 MiB - 32 lands on 8 MiB, one byte more on 16 MiB (H4)', () => {
    expect(paddedSize(8388576)).toBe(8388608);
    expect(paddedSize(8388577)).toBe(16777216);
  });

  it('every size lands on the smallest power-of-two step >= 1024 that holds it plus 32 bytes', () => {
    for (let bytes = 0; bytes <= 70000; bytes += 97) {
      const step = paddedSize(bytes);
      expect(isPowerOfTwo(step)).toBe(true);
      expect(step).toBeGreaterThanOrEqual(1024);
      expect(bytes + 32).toBeLessThanOrEqual(step);
      if (step > 1024) expect(bytes + 32).toBeGreaterThan(step / 2);
    }
  });
});

describe('padPayload: the encoding (H3)', () => {
  it('is step - 28 bytes long, so the wire is exactly the step', () => {
    expect(padPayload(payload(0)).length).toBe(996);
    expect(padPayload(payload(992)).length).toBe(996);
    expect(padPayload(payload(993)).length).toBe(2020);
  });

  it('is a 4-byte big-endian length, the payload, then zeros', () => {
    const body = payload(300);
    const padded = padPayload(body);
    const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
    expect(view.getUint32(0, false)).toBe(300);
    expect(padded.slice(4, 304)).toEqual(body);
    expect(padded.slice(304).every((b) => b === 0)).toBe(true);
  });

  it('agrees with paddedSize: padded length + 28 is paddedSize(bytes) for every size tried', () => {
    for (const n of [
      0, 1, 31, 32, 991, 992, 993, 994, 2015, 2016, 2017, 4064, 4065, 10000, 70000,
    ]) {
      expect(padPayload(payload(n)).length + 28).toBe(paddedSize(n));
    }
  });
});

describe('unpadPayload (H3)', () => {
  it('round-trips every size tried, the boundaries included', () => {
    for (const n of [0, 1, 992, 993, 2016, 2017, 5000]) {
      const body = payload(n);
      expect(unpadPayload(padPayload(body))).toEqual(body);
    }
  });

  it('rejects a length prefix past the buffer', () => {
    const padded = padPayload(payload(10)); // 996 bytes; at most 992 can follow the prefix
    new DataView(padded.buffer, padded.byteOffset).setUint32(0, 993, false);
    expect(() => unpadPayload(padded)).toThrow();
  });

  it('rejects a length prefix of 2^32 - 1', () => {
    const padded = padPayload(payload(10));
    new DataView(padded.buffer, padded.byteOffset).setUint32(0, 0xffffffff, false);
    expect(() => unpadPayload(padded)).toThrow();
  });

  it('accepts a length prefix that exactly fills the buffer', () => {
    const padded = padPayload(payload(992));
    expect(unpadPayload(padded).length).toBe(992);
  });

  it('rejects a buffer shorter than the 4-byte prefix', () => {
    expect(typeof exported('unpadPayload')).toBe('function');
    expect(() => unpadPayload(new Uint8Array(3))).toThrow();
  });
});
