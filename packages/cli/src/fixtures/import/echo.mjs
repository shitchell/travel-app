/**
 * A fixture adapter for `trip import`'s tests (residue C9-02): writes the context it was given
 * (the user and every input's path and text, in order) to `<user>/notes/echo.json`, and no ops.
 */
export default function echo(ctx) {
  return {
    files: { [`${ctx.user}/notes/echo.json`]: { user: ctx.user, inputs: ctx.inputs } },
    ops: [],
  };
}
