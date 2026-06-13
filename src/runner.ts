import { runAssertion, resolveValues, type AssertionResult } from "./assertions";
import { envJudge, type JudgeFn } from "./judge";
import type { Category, EvalCase, EvalResult, EvalRun } from "./cases/types";

const CATEGORIES: Category[] = ["deterministic", "llm-tool"];

export async function runEvals(opts: {
  cases: EvalCase[];
  category?: Category;
  /** Injectable judge for `llm_rubric` assertions; defaults to the env-bound one. */
  judge?: JudgeFn;
}): Promise<EvalRun> {
  let cases = opts.cases;
  if (cases.length === 0) throw new Error("no eval cases registered");
  if (opts.category) {
    cases = cases.filter((c) => c.category === opts.category);
    if (cases.length === 0) throw new Error(`--category '${opts.category}' matched 0 cases`);
  }
  const judge = opts.judge ?? envJudge();

  const results: EvalResult[] = [];
  // Serial execution: recorder cases mutate global fetch and must not interleave.
  for (const c of cases) {
    try {
      const output = await c.target();
      const assertions: AssertionResult[] = [];
      for (const a of c.assertions) {
        if (a.type === "llm_rubric") {
          const { values } = resolveValues(output, a.path);
          if (values.length === 0) {
            assertions.push({ passed: false, message: `llm_rubric at '${a.path}': path did not resolve (judge fail-closed)` });
            continue;
          }
          const v = values[0];
          if (typeof v !== "string" || v.length === 0) {
            assertions.push({ passed: false, message: `llm_rubric at '${a.path}': expected non-empty string to judge, got ${typeof v}` });
            continue;
          }
          const verdict = await judge({ text: v, rubric: a.rubric });
          assertions.push(verdict.score >= a.threshold
            ? { passed: true, message: `judge ${verdict.score.toFixed(2)} >= ${a.threshold} — ${verdict.reasoning}` }
            : { passed: false, message: `judge ${verdict.score.toFixed(2)} < ${a.threshold} — ${verdict.reasoning}` });
        } else {
          assertions.push(runAssertion(a, output));
        }
      }
      const failed = assertions.some((r) => !r.passed);
      results.push({ id: c.id, category: c.category, description: c.description, outcome: failed ? "fail" : "pass", assertions });
    } catch (err) {
      results.push({
        id: c.id, category: c.category, description: c.description, outcome: "error", assertions: [],
        error: { message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined },
      });
    }
  }

  const byCategory = Object.fromEntries(CATEGORIES.map((cat) => {
    const inCat = results.filter((r) => r.category === cat);
    return [cat, { passed: inCat.filter((r) => r.outcome === "pass").length, total: inCat.length }];
  })) as EvalRun["byCategory"];

  return {
    results,
    failures: results.filter((r) => r.outcome === "fail").length,
    errors: results.filter((r) => r.outcome === "error").length,
    byCategory,
  };
}
