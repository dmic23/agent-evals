import { describe, it, expect } from "vitest";
import { runAssertion, resolveValues, type Assertion } from "../assertions";

describe("resolveValues", () => {
  it("resolves dotted paths and array indices", () => {
    expect(resolveValues({ a: { b: [10, 20] } }, "a.b[1]").values).toEqual([20]);
  });
  it("expands [*] wildcards", () => {
    const r = resolveValues({ xs: [{ n: 1 }, { n: 2 }] }, "xs[*].n");
    expect(r.values).toEqual([1, 2]);
    expect(r.expanded).toBe(true);
  });
  it("returns no values for an absent path (not undefined)", () => {
    expect(resolveValues({ a: 1 }, "missing").values).toEqual([]);
  });
});

describe("negative assertions fail-closed when the path is absent", () => {
  // The whole point: a missing field must NOT vacuously pass a "must not contain" check.
  for (const a of [
    { type: "string_not_contains", path: "nope", text: "x" },
    { type: "path_not_matches", path: "nope", pattern: "x" },
    { type: "no_banned_phrase", path: "nope", phrases: ["x"] },
  ] as Assertion[]) {
    it(`${a.type} FAILS on an unresolved path`, () => {
      const r = runAssertion(a, { other: "value" });
      expect(r.passed).toBe(false);
      expect(r.message).toMatch(/did not resolve/);
    });
  }
});

describe("deterministic assertions", () => {
  it("score_threshold enforces min and max", () => {
    expect(runAssertion({ type: "score_threshold", path: "s", min: 0, max: 100 }, { s: 95 }).passed).toBe(true);
    expect(runAssertion({ type: "score_threshold", path: "s", min: 90 }, { s: 80 }).passed).toBe(false);
    expect(runAssertion({ type: "score_threshold", path: "s", min: 0, max: 90 }, { s: 95 }).passed).toBe(false);
  });
  it("score_threshold rejects non-numbers", () => {
    expect(runAssertion({ type: "score_threshold", path: "s", min: 0 }, { s: "95" }).passed).toBe(false);
  });
  it("array_min_length checks length", () => {
    expect(runAssertion({ type: "array_min_length", path: "xs", min: 2 }, { xs: [1, 2] }).passed).toBe(true);
    expect(runAssertion({ type: "array_min_length", path: "xs", min: 2 }, { xs: [1] }).passed).toBe(false);
  });
  it("path_matches requires every wildcard value to match", () => {
    expect(runAssertion({ type: "path_matches", path: "xs[*]", pattern: "^a" }, { xs: ["a1", "a2"] }).passed).toBe(true);
    expect(runAssertion({ type: "path_matches", path: "xs[*]", pattern: "^a" }, { xs: ["a1", "b2"] }).passed).toBe(false);
  });
});

describe("llm_rubric is not a synchronous assertion", () => {
  it("throws if run through runAssertion (must go via the async judge in the runner)", () => {
    expect(() => runAssertion({ type: "llm_rubric", path: "t", rubric: "r", threshold: 0.5 }, { t: "x" }))
      .toThrow(/judge/);
  });
});
