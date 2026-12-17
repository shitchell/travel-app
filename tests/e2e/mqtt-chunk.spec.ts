/**
 * Plan v0.2 C20, spec H15: the app loads mqtt.js with `import('mqtt')` after the first render, so
 * it is a separate chunk, and the main entry chunk (with everything it imports statically) does
 * not contain it. Read as text from the test build the e2e tier's web server builds
 * (`packages/app/dist-test/`); see `support/mqtt-chunk.ts` for how mqtt.js is recognised.
 */
import { expect, test } from '@playwright/test';
import { builtChunks, hasAnyMqtt, hasMqtt, MQTT_MARKERS } from './support/mqtt-chunk.js';

test.describe('H15: mqtt.js is a lazy chunk, not in the main entry', () => {
  test('the main entry chunk holds none of mqtt.js', () => {
    const chunks = builtChunks();
    expect(chunks.entry).toMatch(/^assets\/.+\.js$/);
    const text = chunks.text(chunks.entry);
    expect(text.length).toBeGreaterThan(0);
    for (const marker of MQTT_MARKERS) expect(text, marker).not.toContain(marker);
  });

  test('no chunk the entry imports statically holds mqtt.js either', () => {
    const chunks = builtChunks();
    expect(chunks.eager).toContain(chunks.entry);
    expect(chunks.eager.filter((f) => hasAnyMqtt(chunks.text(f)))).toEqual([]);
  });

  test('exactly one other chunk holds mqtt.js, and it is outside the eager set', () => {
    const chunks = builtChunks();
    const holders = chunks.all.filter((f) => hasMqtt(chunks.text(f)));
    expect(holders).toHaveLength(1);
    expect(chunks.eager).not.toContain(holders[0]);
  });

  test('the app code reaches that chunk by a dynamic import', () => {
    const chunks = builtChunks();
    const holder = chunks.all.find((f) => hasMqtt(chunks.text(f)));
    expect(holder, 'a chunk holding mqtt.js').toBeDefined();
    const name = (holder ?? '').replace(/^assets\//, '');
    const importers = chunks.all.filter((f) =>
      // The minifier may quote the specifier with backticks (vite 8 does): any quote counts.
      new RegExp(
        `import\\(\\s*["'\`]\\./${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'\`]`,
      ).test(chunks.text(f)),
    );
    expect(importers.length).toBeGreaterThan(0);
  });
});
