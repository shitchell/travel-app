/**
 * The CSP-strict page's control (BUILD 6 deferred table, Ajv row; spike 3 §2; residue R3-13):
 * runtime compilation with `new Ajv2020().compile()`, which the page's CSP must block. esbuild
 * bundles this for the browser to `dist/control.js` (playwright.config.ts's web server command);
 * it is never part of `@trip/core`'s `dist/validators.js`.
 */
import Ajv2020 from 'ajv/dist/2020.js';

/** Compiles a small schema at runtime; under the strict CSP this throws an `EvalError`. */
export function compileControl() {
  return new Ajv2020().compile({
    type: 'object',
    properties: { name: { type: 'string' } },
    required: ['name'],
  });
}
