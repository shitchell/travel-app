/**
 * The built-in Task templates (plan v0.1 C6; test-results/c6/contract.md "Core API"; DESIGN
 * §10.1). `meta.tasks` is `defaults/tasks.json`'s records without `$schema`, generated at build
 * time like `meta.manifest`. node:fs is used here in the test only.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { meta } from './index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('meta.tasks (the resolver builtinTasks)', () => {
  it("deep-equals defaults/tasks.json's records, without $schema", () => {
    const file = JSON.parse(readFileSync(join(ROOT, 'defaults', 'tasks.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(file['$schema']).toBe('urn:trip:schema:tasks');
    const records = Object.fromEntries(Object.entries(file).filter(([k]) => k !== '$schema'));
    expect(meta.tasks).toEqual(records);
  });

  it('carries the built-in restock template', () => {
    expect(Object.keys(meta.tasks)).toContain('restock');
  });
});
