/**
 * Contract fixtures for the GitHub contents mock, transcribed from spike 1's recorded evidence
 * (`.ai/spikes/1-github-round-trip.md` §1-§3), so recording needs no token (BUILD 5.5). An entry
 * with `transcribed: false` is the mock's own choice where spike 1 recorded nothing.
 */

export interface GitHubFixture {
  /** True when the values were recorded by spike 1; false when the mock chose them. */
  readonly transcribed: boolean;
  /** Where the values come from: `spike 1 §n …` for a transcribed entry. */
  readonly source: string;
}

export const githubFixtures = {
  /** §1: the preflight's status and its allow headers, cut to the parts spike 1 kept. */
  preflight: {
    transcribed: true,
    source: 'spike 1 §1 CORS on the contents API (preflight)',
    status: 204,
    headers: {
      'Access-Control-Allow-Headers':
        'Authorization, Content-Type, If-Match, If-Modified-Since, If-None-Match, If-Unmodified-Since, Accept-Encoding',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Max-Age': '86400',
    },
  },
  /** §1: every response, errors included, carries these. */
  cors: {
    transcribed: true,
    source: 'spike 1 §1 CORS on the contents API (response headers)',
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'ETag, Link, Location, Retry-After',
    },
  },
  /** §2: signed-in responses are `private`, with the same shared-cache max age. */
  cacheControl: {
    transcribed: true,
    source: 'spike 1 §2 ETag and 304 with the raw media type (cache-control)',
    value: 'private, max-age=60, s-maxage=60',
  },
  /** §2: a raw read's ETag is the blob sha in quotes; a matching If-None-Match gets 304. */
  rawRead: {
    transcribed: true,
    source: 'spike 1 §2 ETag and 304 with the raw media type',
    accept: 'application/vnd.github.raw',
    etag: '"<blob sha>"',
    notModifiedStatus: 304,
  },
  /** §2: a 1.5 MB file's JSON form has no content; the raw form still works. */
  jsonFormLimit: {
    transcribed: true,
    source: 'spike 1 §2 ETag and 304 with the raw media type (1.5 MB file, JSON form)',
    recordedBytes: 1_500_012,
    above: { encoding: 'none', content: '' },
  },
  /** Not recorded: the exact cutoff; spike 1 saw only a 1.5 MB file. */
  jsonFormBoundary: {
    transcribed: false,
    source: 'mock choice: the JSON form keeps its content up to 1,048,576 bytes',
    maxContentBytes: 1_048_576,
  },
  /** Not recorded: the JSON form's `type`, `name`, `path` and `size` fields and its wrapping. */
  jsonFormFields: {
    transcribed: false,
    source: 'mock choice: GitHub documented JSON form fields, base64 wrapped at 60 columns',
    fields: ['type', 'name', 'path', 'size'],
    wrapColumns: 60,
  },
  /** §2: a PUT's new blob sha is `content.sha`; its ETag is a weak tag that isn't the blob sha. */
  putResponse: {
    transcribed: true,
    source: 'spike 1 §2 ETag and 304 with the raw media type (PUT response)',
    shaFrom: 'content.sha',
    etag: 'W/"<not the blob sha>"',
  },
  /** §3: a lost race names commit shas. */
  race409: {
    transcribed: true,
    source: 'spike 1 §3 two tabs putting at once (race)',
    status: 409,
    message: 'is at <new commit> but expected <old commit>',
  },
  /** §3: a stale `sha` names the current blob sha. */
  staleSha409: {
    transcribed: true,
    source: 'spike 1 §3 two tabs putting at once (stale sha)',
    status: 409,
    message: '... does not match <blob sha>',
  },
  /** Not recorded: what precedes "does not match"; the mock puts the path there. */
  staleShaPathPrefix: {
    transcribed: false,
    source: 'mock choice: the stale-sha message starts with the path',
    message: '<path> does not match <blob sha>',
  },
  /** Not recorded: a `sha` sent for a path that doesn't exist. */
  staleShaMissingPath: {
    transcribed: false,
    source: 'mock choice: a sha for a missing path is stale, so the stale-sha 409',
    status: 409,
  },
  /** §3: a PUT with no `sha` to a file that exists. */
  noSha422: {
    transcribed: true,
    source: 'spike 1 §3 two tabs putting at once (no sha)',
    status: 422,
    message: 'Invalid request.\n\n"sha" wasn\'t supplied.',
  },
  /** Not recorded: which check wins when a race is pending and the PUT has no `sha`. */
  raceBeforeNoSha: {
    transcribed: false,
    source: 'mock choice: a pending race is checked before the missing sha',
  },
  /** Not recorded: a PUT that creates a file. */
  putCreate: {
    transcribed: false,
    source: 'mock choice: a create returns 201, in GitHub documented shape',
    status: 201,
  },
  /** Not recorded: a PUT whose body has no `content`. */
  contentMissing422: {
    transcribed: false,
    source: 'mock choice: modelled on the recorded no-sha 422',
    status: 422,
    message: 'Invalid request.\n\n"content" wasn\'t supplied.',
  },
  /** Not recorded: the error body's fields beside `message`, in GitHub's documented shape. */
  errorBody: {
    transcribed: false,
    source: 'mock choice: GitHub REST error shape (message, documentation_url, status)',
    documentationUrl: 'https://docs.github.com/rest/repos/contents',
  },
  /** Not recorded: a GET of a missing path or branch. */
  notFound: {
    transcribed: false,
    source: 'mock choice: a missing path or branch',
    status: 404,
    message: 'Not Found',
  },
  /** Not recorded (residue R4-03): content kept per branch, read by `?ref=`, written by `branch`. */
  refs: {
    transcribed: false,
    source: 'mock choice: residue R4-03, per-branch content',
    defaultBranch: 'main',
    branches: ['main', 'bundle'],
  },
} as const satisfies Record<string, GitHubFixture & Record<string, unknown>>;
