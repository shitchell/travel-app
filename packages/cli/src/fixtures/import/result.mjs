/**
 * A fixture adapter for `trip import`'s tests (residue C9-02): returns the value its first input
 * holds as JSON, whatever its shape, so each test states the exact result it feeds the CLI. With no
 * inputs it returns an empty result. Asynchronous, so the CLI's await of a Promise is exercised.
 */
export default async function resultFromInput(ctx) {
  const [first] = ctx.inputs;
  if (first === undefined) return { files: {}, ops: [] };
  return JSON.parse(first.text);
}
