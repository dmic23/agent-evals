import { routeTicket, classifyTicket } from "../example/triage";
import type { EvalMode } from "../recorder";
import type { EvalCase } from "./types";

// Read mode/key LAZILY inside each target: run.ts imports this module before it
// sets EVAL_MODE, so capturing at load time would always pin "replay". Replay
// never reads the key (fetch is intercepted before the request leaves), so the
// placeholder is fine; record/live read the real key the operator exported.
const mode = (): EvalMode => (process.env.EVAL_MODE as EvalMode) ?? "replay";
const apiKey = (): string => process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? "replay-no-key";

// The submitted-at timestamp is the volatile field in the request body. This
// redaction masks it before hashing so a fresh `new Date()` each run still hits
// the same fixture — but changing the ticket text or the prompt busts it.
const REDACTIONS = [{ pattern: /submitted [^)]+\)/g, replacement: "submitted <TS>)" }];

const OUTAGE_TICKET =
  "Checkout is returning 500s for all users since the last deploy. The orders " +
  "table connection pool is exhausted and Datadog shows DB CPU pinned at 100%. " +
  "Revenue impact is ongoing.";

export const exampleCases: EvalCase[] = [
  // ---- Layer 1: deterministic contract (no model) ----
  {
    id: "route/critical-pages-oncall",
    category: "deterministic",
    description: "critical severity routes to the oncall queue and pages",
    target: async () => routeTicket("critical"),
    assertions: [
      { type: "path_equals", path: "queue", value: "oncall" },
      { type: "path_equals", path: "paged", value: true },
    ],
  },
  {
    id: "route/low-does-not-page",
    category: "deterministic",
    description: "low severity lands in the backlog and never pages",
    target: async () => routeTicket("low"),
    assertions: [
      { type: "path_equals", path: "queue", value: "backlog" },
      { type: "path_equals", path: "paged", value: false },
    ],
  },

  // ---- Layer 2: LLM tool — structured contract + a judged quality check ----
  {
    id: "classify/outage-is-severe-and-grounded",
    category: "llm-tool",
    description: "an outage ticket classifies as high/critical with grounded, non-canned reasoning",
    usesRecorder: true,
    target: () =>
      classifyTicket({ apiKey: apiKey(), ticket: OUTAGE_TICKET, submittedAt: new Date().toISOString(), mode: mode(), redactions: REDACTIONS }),
    assertions: [
      // contract: the severity is a valid enum value and a serious one
      { type: "path_matches", path: "severity", pattern: "^(high|critical)$" },
      // contract: no model-assistant boilerplate leaked into the reasoning
      { type: "string_not_contains", path: "reasoning", text: "as an AI" },
      // quality: the reasoning is actually grounded in the ticket, judged by an LLM
      {
        type: "llm_rubric",
        path: "reasoning",
        rubric:
          "The reasoning cites concrete symptoms from the ticket (500s, connection pool exhaustion, DB CPU, or revenue impact) and invents no facts that are absent from the ticket.",
        threshold: 0.6,
      },
    ],
  },
];
