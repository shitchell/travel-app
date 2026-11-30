import { describe, expect, it } from 'vitest';
import { packageName } from './index.js';

describe('@trip/test-bridge skeleton', () => {
  it('exports its package name', () => {
    expect(packageName).toBe('@trip/test-bridge');
  });
});
