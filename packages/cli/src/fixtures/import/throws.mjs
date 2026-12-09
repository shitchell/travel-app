/** A fixture adapter for `trip import`'s tests (residue C9-03): it always throws. */
export default function fail() {
  throw new Error('example adapter failure');
}
