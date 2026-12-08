import type {
  FullResult,
  Reporter,
  TestCase,
  TestResult,
  TestStep,
} from '@playwright/test/reporter';

/**
 * Fails an e2e run in which a test passed having asserted nothing ("a run that asserted nothing is
 * a failure"; BUILD 6, tests per tier: "non-zero assertion counts"). vitest gets the same through
 * `expect.hasAssertions()` in vitest.setup.ts; Playwright has no such switch, so this reporter
 * counts each test's steps of category 'expect' (nested ones included: onStepEnd sees every step)
 * and, at the end, lists each test whose final result passed with none and fails the run.
 */
export default class AssertionTally implements Reporter {
  private readonly expects = new Map<TestResult, number>();
  private readonly finals = new Map<TestCase, TestResult>();

  onStepEnd(_test: TestCase, result: TestResult, step: TestStep): void {
    if (step.category === 'expect') this.expects.set(result, (this.expects.get(result) ?? 0) + 1);
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    // A retried test reports several results; the last one is its outcome.
    this.finals.set(test, result);
  }

  onEnd(): Promise<{ status?: FullResult['status'] } | undefined> {
    let total = 0;
    const none: string[] = [];
    for (const [test, result] of this.finals) {
      const n = this.expects.get(result) ?? 0;
      total += n;
      if (result.status === 'passed' && n === 0) none.push(test.title);
    }
    for (const title of none) {
      console.log(`assertion-tally: '${title}' passed with zero assertions`);
    }
    console.log(
      `assertion-tally: ${String(this.finals.size)} test(s), ${String(total)} assertion(s), ${String(none.length)} with none`,
    );
    // Overriding the status makes the run exit non-zero.
    return Promise.resolve(none.length > 0 ? { status: 'failed' } : undefined);
  }

  printsToStdio(): boolean {
    return true;
  }
}
