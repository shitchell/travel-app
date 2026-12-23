import { describe, expect, it } from 'vitest';
import { appDefines } from './defines.js';

describe('appDefines', () => {
  it('marks the test build only in mode test', () => {
    expect(appDefines('test', {})['__TRIP_TEST__']).toBe('true');
    expect(appDefines('production', {})['__TRIP_TEST__']).toBe('false');
  });

  it('turns real geolocation on only for TRIP_REAL_GEO=1', () => {
    expect(appDefines('test', { TRIP_REAL_GEO: '1' })['__TRIP_REAL_GEO__']).toBe('true');
    expect(appDefines('test', { TRIP_REAL_GEO: '0' })['__TRIP_REAL_GEO__']).toBe('false');
    expect(appDefines('test', { TRIP_REAL_GEO: 'true' })['__TRIP_REAL_GEO__']).toBe('false');
    expect(appDefines('test', {})['__TRIP_REAL_GEO__']).toBe('false');
  });
});
