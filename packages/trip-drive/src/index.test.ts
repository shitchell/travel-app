import { describe, expect, it } from 'vitest';
import { packageName } from './index.js';

describe('@trip/trip-drive skeleton', () => {
  it('exports its package name', () => {
    expect(packageName).toBe('@trip/trip-drive');
  });
});
