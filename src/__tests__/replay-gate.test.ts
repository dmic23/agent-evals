import { describe, it, expect } from "vitest";
import { runEvals } from "../runner";
import { exampleCases } from "../cases/example.cases";

/**
 * The replay gate, wired into `pnpm test`. Until this existed, `pnpm test` ran
 * only the unit tests and never touched the example cases or fixtures — so the
 * README/AGENTS/llms.txt claim that "pnpm test runs the replay gate" was false,
 * and deleting fixtures/ left the suite green. This runs the full example suite
 * in replay mode: no network, no API key, served entirely from fixtures. It is
 * the same gate `pnpm eval` runs, now enforced by CI via vitest.
 */
describe("replay gate", () => {
  it("all example cases pass in replay mode — offline, no API key", async () => {
    const prev = process.env.EVAL_MODE;
    process.env.EVAL_MODE = "replay";
    try {
      const run = await runEvals({ cases: exampleCases });
      // Distinguish the two failure modes for a useful message on regression.
      expect(run.errors, "cases errored (missing fixture or thrown target)").toBe(0);
      expect(run.failures, "cases failed an assertion").toBe(0);
      expect(run.results.length).toBe(exampleCases.length);
    } finally {
      if (prev === undefined) delete process.env.EVAL_MODE;
      else process.env.EVAL_MODE = prev;
    }
  });
});
