/**
 * Export outbox, the last-resort file (residue C11-08; DESIGN §10 "Outbox durability", §21 phase
 * 1; design:D86): every op the outbox still holds, verbatim, in id order.
 */
import type { Op } from '@trip/core';

export interface ExportInput {
  device: string;
  actor: string;
  records: readonly { op: Op; delivered: boolean }[];
  nowMs: number;
}

/** `{fileName, text}`: `trip-outbox-<device>-<UTC time, digits only>.json` and the envelope. */
export function exportOutbox(input: ExportInput): { fileName: string; text: string } {
  const exportedAt = new Date(input.nowMs).toISOString();
  const ops = input.records
    .map((r) => r.op)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const doc = {
    kind: 'trip-outbox',
    v: 1,
    exportedAt,
    device: input.device,
    actor: input.actor,
    ops,
  };
  return {
    fileName: `trip-outbox-${input.device}-${exportedAt.replace(/\D/g, '')}.json`,
    text: `${JSON.stringify(doc, null, 2)}\n`,
  };
}
