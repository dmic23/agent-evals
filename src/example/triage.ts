import { geminiGenerate } from "../provider";
import { withRecorder, type EvalMode, type Redaction } from "../recorder";

/**
 * EXAMPLE DOMAIN — a tiny support-ticket triage agent, here only to exercise the
 * harness. Replace this file with your own tools; the harness is the product.
 * It shows the two layers the harness keeps separate:
 *   - routeTicket   : a pure, deterministic contract (Layer 1 — no model).
 *   - classifyTicket: an LLM-backed structured tool (Layer 2 — recordable).
 */

export type Severity = "low" | "medium" | "high" | "critical";

const QUEUE: Record<Severity, string> = {
  low: "backlog",
  medium: "standard",
  high: "priority",
  critical: "oncall",
};

/** Layer 1: pure routing contract. No network, no model — a deterministic case. */
export function routeTicket(severity: Severity): { queue: string; paged: boolean } {
  const queue = QUEUE[severity];
  if (!queue) throw new Error(`unknown severity '${severity}'`);
  return { queue, paged: severity === "critical" };
}

const TRIAGE_SCHEMA = {
  type: "object",
  properties: {
    category: { type: "string" },
    severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
    reasoning: { type: "string" },
  },
  required: ["category", "severity", "reasoning"],
} as const;

const TRIAGE_SYSTEM =
  "You triage software support tickets. Return the category, a severity " +
  "(low|medium|high|critical), and one sentence of reasoning grounded in the " +
  "ticket text. Never invent facts that are not in the ticket.";

export type TriageResult = { category: string; severity: string; reasoning: string };

/** Layer 2: LLM-backed structured classification, run through the recorder. The
 * `submittedAt` timestamp is volatile, so callers pass a redaction that masks it
 * — proving a clock tick does not bust the fixture but a real prompt change does. */
export async function classifyTicket(opts: {
  apiKey: string;
  ticket: string;
  submittedAt: string;
  mode: EvalMode;
  redactions?: Redaction[];
}): Promise<TriageResult> {
  const user = `Ticket (submitted ${opts.submittedAt}):\n${opts.ticket}`;
  const result = await withRecorder(
    opts.mode,
    () => geminiGenerate({ apiKey: opts.apiKey, model: "gemini-2.5-flash", system: TRIAGE_SYSTEM, user, schema: TRIAGE_SCHEMA }),
    { redactions: opts.redactions },
  );
  return result as TriageResult;
}
