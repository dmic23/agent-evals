import { geminiGenerate } from "./provider";
import { withRecorder, type EvalMode, type Redaction } from "./recorder";

export type JudgeVerdict = { score: number; reasoning: string };

/** Signature the runner depends on. Injectable so unit tests never hit a model. */
export type JudgeFn = (input: { text: string; rubric: string }) => Promise<JudgeVerdict>;

const JUDGE_SYSTEM =
  "You are a strict evaluator. Score from 0.0 to 1.0 how well OUTPUT satisfies RUBRIC. " +
  "Be conservative: when uncertain, score low. Return JSON {score, reasoning}; reasoning is one sentence.";

const JUDGE_SCHEMA = {
  type: "object",
  properties: { score: { type: "number" }, reasoning: { type: "string" } },
  required: ["score", "reasoning"],
} as const;

/**
 * The LLM-as-judge — the *quality* half of the harness. Runs through the same
 * recorder seam as the system under test, so on `replay` the judge's verdict is
 * served from a fixture (deterministic, offline) and on `record`/`live` it makes
 * a real call. The judge's request body is the (already-deterministic-on-replay)
 * output text plus the static rubric, so it needs no redactions.
 */
export function makeJudge(opts: { apiKey: string; mode: EvalMode; model?: string; redactions?: Redaction[] }): JudgeFn {
  return async ({ text, rubric }) => {
    const result = await withRecorder(
      opts.mode,
      () => geminiGenerate({
        apiKey: opts.apiKey,
        model: opts.model ?? "gemini-2.5-flash",
        system: JUDGE_SYSTEM,
        user: `RUBRIC:\n${rubric}\n\nOUTPUT:\n${text}`,
        schema: JUDGE_SCHEMA,
      }),
      { redactions: opts.redactions },
    );
    const score = typeof result.score === "number" ? result.score : Number(result.score);
    const reasoning = typeof result.reasoning === "string" ? result.reasoning : "";
    if (Number.isNaN(score)) throw new Error(`judge returned a non-numeric score: ${JSON.stringify(result)}`);
    return { score, reasoning };
  };
}

/** Default judge bound to the process env (used by the CLI runner). */
export function envJudge(): JudgeFn {
  const mode = (process.env.EVAL_MODE as EvalMode) ?? "replay";
  const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? "replay-no-key";
  return makeJudge({ apiKey, mode });
}
