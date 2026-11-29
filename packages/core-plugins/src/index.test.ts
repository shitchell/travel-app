import { describe, expect, it } from 'vitest';
import { packageName } from './index.js';

describe('@trip/core-plugins skeleton', () => {
  it('exports its package name', () => {
    expect(packageName).toBe('@trip/core-plugins');
  });
});
