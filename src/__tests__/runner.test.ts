import { describe, it, expect } from "vitest";
import { runEvals } from "../runner";
import type { EvalCase } from "../cases/types";
import type { JudgeFn } from "../judge";

// A fake judge so the runner is tested without any network/model call.
const fakeJudge = (score: number): JudgeFn => async () => ({ score, reasoning: "fake" });

describe("runEvals", () => {
  it("passes a deterministic case whose assertions hold", async () => {
    const cases: EvalCase[] = [{
      id: "ok", category: "deterministic", description: "",
      target: async () => ({ q: "oncall" }),
      assertions: [{ type: "path_equals", path: "q", value: "oncall" }],
    }];
    const run = await runEvals({ cases, judge: fakeJudge(1) });
    expect(run.failures).toBe(0);
    expect(run.errors).toBe(0);
  });

  it("records an error (not a pass) when the target throws", async () => {
    const cases: EvalCase[] = [{
      id: "boom", category: "deterministic", description: "",
      target: async () => { throw new Error("kaboom"); },
      assertions: [{ type: "path_equals", path: "q", value: "x" }],
    }];
    const run = await runEvals({ cases, judge: fakeJudge(1) });
    expect(run.errors).toBe(1);
    expect(run.results[0]!.error?.message).toMatch(/kaboom/);
  });

  it("llm_rubric passes/fails on the judge score vs threshold", async () => {
    const mk = (): EvalCase => ({
      id: "judged", category: "llm-tool", description: "",
      target: async () => ({ text: "some reasoning" }),
      assertions: [{ type: "llm_rubric", path: "text", rubric: "grounded", threshold: 0.6 }],
    });
    expect((await runEvals({ cases: [mk()], judge: fakeJudge(0.9) })).failures).toBe(0);
    expect((await runEvals({ cases: [mk()], judge: fakeJudge(0.3) })).failures).toBe(1);
  });

  it("llm_rubric fails closed when the path does not resolve (judge never called)", async () => {
    let called = false;
    const spyJudge: JudgeFn = async () => { called = true; return { score: 1, reasoning: "" }; };
    const cases: EvalCase[] = [{
      id: "no-path", category: "llm-tool", description: "",
      target: async () => ({ other: "value" }),
      assertions: [{ type: "llm_rubric", path: "missing", rubric: "r", threshold: 0.5 }],
    }];
    const run = await runEvals({ cases, judge: spyJudge });
    expect(run.failures).toBe(1);
    expect(called).toBe(false);
  });
});
