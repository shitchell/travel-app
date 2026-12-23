/**
 * The first-run guide's token link (chunk 25, issue #25, spec Part C.1; ruling R5): GitHub's
 * fine-grained token form, opened with the token's name, the longest expiry (366 days, fewest
 * re-pairs) and repository contents read and write filled in. `target_name`, the resource owner,
 * is set only when the deployment's config names the data repo. The not-paired shell carries it
 * (`host/view.ts`).
 */

const TOKEN_FORM = 'https://github.com/settings/personal-access-tokens/new';

/** GitHub's new fine-grained token form for the data repo (`repo` from config, when it names one). */
export function tokenLink(repo?: { owner: string; repo: string }): string {
  const params = new URLSearchParams({
    name: 'Trip app',
    description: 'For the Trip app. Under Repository access, pick only your trip data repository.',
    expires_in: '366',
    contents: 'write',
  });
  if (repo !== undefined) params.set('target_name', repo.owner);
  return `${TOKEN_FORM}?${params.toString()}`;
}
