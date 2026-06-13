import type { Assertion, AssertionResult } from "../assertions";

export type Category = "deterministic" | "llm-tool";

export type EvalCase = {
  id: string;
  category: Category;
  description: string;
  /** Invokes the system under test; closes over its own input. `unknown` return
   * is a deliberate decoupling — the assertion engine resolves paths into it. */
  target: () => Promise<unknown>;
  assertions: Assertion[];
  /** Cases that install the fetch recorder must run serially (see runner). */
  usesRecorder?: boolean;
};

export type EvalOutcome = "pass" | "fail" | "error";

export type EvalResult = {
  id: string;
  category: Category;
  description: string;
  outcome: EvalOutcome;
  assertions: AssertionResult[];
  error?: { message: string; stack?: string };
};

export type EvalRun = {
  results: EvalResult[];
  failures: number;
  errors: number;
  byCategory: Record<Category, { passed: number; total: number }>;
};
