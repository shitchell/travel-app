import { describe, expect, it } from 'vitest';
import { mountApp } from './app.js';

describe('@trip/app skeleton', () => {
  it('mounts the shell text into its root', () => {
    const root = { textContent: '' } as unknown as HTMLElement;
    mountApp(root);
    expect(root.textContent).toBe('Trip');
  });
});
