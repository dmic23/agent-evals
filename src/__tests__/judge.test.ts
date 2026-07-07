import { describe, it, expect } from "vitest";
import { makeJudge } from "../judge";

/**
 * Pins the judge's fail-closed score validation. The judge model is stubbed via
 * a fake fetch (record mode) so these never hit a network — we only assert how
 * makeJudge handles the verdict the model returns, including hostile ones.
 */
function stubFetch(verdict: unknown) {
  return (async () =>
    new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(verdict) }] } }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as unknown as typeof fetch;
}

describe("judge score validation (fail-closed)", () => {
  const cases: Array<[string, unknown]> = [
    ["a boolean coerced to 1.0", { score: true, reasoning: "x" }],
    ["an out-of-range number", { score: 7, reasoning: "x" }],
    ["a negative number", { score: -1, reasoning: "x" }],
    ["a numeric string", { score: "1", reasoning: "x" }],
    ["NaN", { score: NaN, reasoning: "x" }],
    ["a missing score", { reasoning: "x" }],
  ];

  for (const [label, verdict] of cases) {
    it(`rejects ${label}`, async () => {
      const real = globalThis.fetch;
      globalThis.fetch = stubFetch(verdict);
      try {
        const judge = makeJudge({ apiKey: "k", mode: "live" });
        await expect(judge({ text: "out", rubric: "r" })).rejects.toThrow(/out-of-range or non-numeric/);
      } finally {
        globalThis.fetch = real;
      }
    });
  }

  it("accepts a valid in-range score", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = stubFetch({ score: 0.8, reasoning: "grounded" });
    try {
      const judge = makeJudge({ apiKey: "k", mode: "live" });
      await expect(judge({ text: "out", rubric: "r" })).resolves.toEqual({ score: 0.8, reasoning: "grounded" });
    } finally {
      globalThis.fetch = real;
    }
  });
});
