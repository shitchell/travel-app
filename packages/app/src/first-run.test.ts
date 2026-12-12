/**
 * The first-run guide's token link (chunk 25, issue #25, spec Part C.1; ruling R5): GitHub's
 * fine-grained token form, opened with the token's name, expiry and permission filled in.
 * `target_name` (the data repo's owner) is set only when the deployment's config names a repo.
 * The not-paired shell that carries the link is proven in tests/e2e/first-run-guide.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { tokenLink } from './first-run.js';

const BASE = 'https://github.com/settings/personal-access-tokens/new';
const REPO = { owner: 'demo-owner', repo: 'demo-data' };

const parse = (href: string): URL => new URL(href);

describe('tokenLink (R5)', () => {
  it("opens GitHub's new fine-grained token form (base URL, no fragment)", () => {
    for (const href of [tokenLink(), tokenLink(REPO)]) {
      const url = parse(href);
      expect(`${url.origin}${url.pathname}`).toBe(BASE);
      expect(url.hash).toBe('');
    }
  });

  it('names the token "Trip app", within GitHub\'s 40-character limit', () => {
    for (const href of [tokenLink(), tokenLink(REPO)]) {
      const name = parse(href).searchParams.get('name');
      expect(name).toBe('Trip app');
      expect((name ?? '').length).toBeLessThanOrEqual(40);
    }
  });

  it('asks for the longest expiry, 366 days', () => {
    expect(parse(tokenLink()).searchParams.get('expires_in')).toBe('366');
    expect(parse(tokenLink(REPO)).searchParams.get('expires_in')).toBe('366');
  });

  it('asks for repository contents read and write', () => {
    expect(parse(tokenLink()).searchParams.get('contents')).toBe('write');
    expect(parse(tokenLink(REPO)).searchParams.get('contents')).toBe('write');
  });

  it('carries a description telling the user to pick only the data repository', () => {
    for (const href of [tokenLink(), tokenLink(REPO)]) {
      const description = parse(href).searchParams.get('description');
      expect(description).not.toBeNull();
      expect((description ?? '').trim().length).toBeGreaterThan(0);
      expect(description ?? '').toMatch(/repositor/i);
    }
  });

  it("with a repo, sets target_name to the repo's owner", () => {
    expect(parse(tokenLink(REPO)).searchParams.get('target_name')).toBe('demo-owner');
    expect(
      parse(tokenLink({ owner: 'other-owner', repo: 'x' })).searchParams.get('target_name'),
    ).toBe('other-owner');
  });

  it('with no repo, omits target_name entirely', () => {
    expect(parse(tokenLink()).searchParams.has('target_name')).toBe(false);
    expect(parse(tokenLink(undefined)).searchParams.has('target_name')).toBe(false);
  });

  it('sets exactly the R5 parameters, each once', () => {
    const keys = (href: string): string[] => [...parse(href).searchParams.keys()].sort();
    expect(keys(tokenLink())).toEqual(['contents', 'description', 'expires_in', 'name']);
    expect(keys(tokenLink(REPO))).toEqual([
      'contents',
      'description',
      'expires_in',
      'name',
      'target_name',
    ]);
  });

  it('encodes an owner with URL-special characters so it round-trips', () => {
    const owner = 'a&b=c';
    expect(parse(tokenLink({ owner, repo: 'r' })).searchParams.get('target_name')).toBe(owner);
  });
});
