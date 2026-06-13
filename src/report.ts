import type { EvalRun } from "./cases/types";

export function formatReport(run: EvalRun): string {
  const lines: string[] = [];
  const total = run.results.length;
  const passed = run.results.filter((r) => r.outcome === "pass").length;
  lines.push(`Eval run — ${passed}/${total} passed, ${run.failures} failed, ${run.errors} errored`);
  for (const [cat, { passed: p, total: t }] of Object.entries(run.byCategory)) {
    if (t === 0) continue;
    lines.push(`  ${cat.padEnd(14)} ${p}/${t}  (${Math.round((p / t) * 100)}%)`);
  }
  for (const r of run.results) {
    if (r.outcome === "pass") continue;
    lines.push(`  ✗ [${r.outcome}] ${r.id} — ${r.description}`);
    if (r.error) lines.push(`      error: ${r.error.message}`);
    for (const a of r.assertions.filter((x) => !x.passed)) lines.push(`      assert: ${a.message}`);
  }
  return lines.join("\n");
}

export function toJSON(run: EvalRun): string {
  const total = run.results.length;
  const passed = run.results.filter((r) => r.outcome === "pass").length;
  return JSON.stringify({ summary: { total, passed, failures: run.failures, errors: run.errors }, ...run }, null, 2);
}
