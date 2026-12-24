/**
 * `ics.ts` TEXT escaping (RFC 5545 §3.3.11; chunk 48 review F7): every line break, CRLF, LF or a
 * lone CR, becomes `\n`, so no raw CR reaches a content line.
 */
import { describe, expect, it } from 'vitest';
import { escapeText } from './ics.js';

describe('escapeText', () => {
  it('escapes backslash, semicolon and comma', () => {
    expect(escapeText('a\\b;c,d')).toBe(String.raw`a\\b\;c\,d`);
  });

  it('turns CRLF, LF and a lone CR each into one \\n', () => {
    expect(escapeText('a\r\nb\nc\rd')).toBe('a\\nb\\nc\\nd');
  });

  it('leaves no raw CR or LF', () => {
    expect(escapeText('\r\r\n\n\r')).not.toMatch(/[\r\n]/);
    expect(escapeText('\r\r\n\n\r')).toBe('\\n\\n\\n\\n');
  });
});
