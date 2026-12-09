/**
 * The CSP-strict page's one script (tests/e2e/csp-strict.spec.ts; residue R3-13). It listens for
 * `securitypolicyviolation` before anything else, then:
 *   1. imports the built validators (`/validators.js`, `@trip/core`'s `dist/validators.js`) and
 *      calls each once with `{}`, recording its result, whether it threw, and the violations seen;
 *   2. imports the control (`/control.js`) and runs `new Ajv2020().compile()`, recording whether it
 *      threw, the error's name, and the violations seen;
 * and publishes both phases on `window.__csp` for the test to read. Violation events can arrive
 * after the code that caused them returns, so each phase waits before it is closed.
 */
const violations = [];
document.addEventListener('securitypolicyviolation', (e) => {
  violations.push({
    effectiveDirective: e.effectiveDirective,
    violatedDirective: e.violatedDirective,
    blockedURI: e.blockedURI,
  });
});

function settle() {
  return new Promise((resolve) => {
    setTimeout(resolve, 100);
  });
}

function errorText(err) {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

async function validatorPhase() {
  const start = violations.length;
  const calls = [];
  const { validators } = await import('/validators.js');
  for (const [id, validate] of Object.entries(validators)) {
    try {
      calls.push({ id, result: validate({}), threw: null });
    } catch (err) {
      calls.push({ id, result: null, threw: errorText(err) });
    }
  }
  await settle();
  return { calls, violations: violations.slice(start) };
}

async function controlPhase() {
  const start = violations.length;
  let threw = false;
  let errorName = null;
  try {
    const { compileControl } = await import('/control.js');
    compileControl();
  } catch (err) {
    threw = true;
    errorName = err instanceof Error ? err.name : String(err);
  }
  await settle();
  return { threw, errorName, violations: violations.slice(start) };
}

const validatorResult = await validatorPhase();
const controlResult = await controlPhase();
window.__csp = { validators: validatorResult, control: controlResult };
