import { beforeEach, expect } from 'vitest';

// Every test must assert something (BUILD 6: tests pass "with non-zero assertion counts").
beforeEach(() => {
  expect.hasAssertions();
});
