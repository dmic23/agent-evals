import { defineCommand, runMain } from "citty";
import { writeFileSync } from "node:fs";
import { runEvals } from "./runner";
import { formatReport, toJSON } from "./report";
import { exampleCases } from "./cases/example.cases";
import type { Category } from "./cases/types";
import type { EvalMode } from "./recorder";

const VALID_MODES: EvalMode[] = ["replay", "record", "live"];
const ALL = [...exampleCases];

const main = defineCommand({
  meta: { name: "eval", description: "A record/replay eval harness for LLM tools" },
  args: {
    mode: { type: "string", default: "replay", description: "replay | record | live" },
    category: { type: "string", description: "deterministic | llm-tool" },
    json: { type: "string", description: "write a JSON report to this path" },
  },
  async run({ args }) {
    const mode = args.mode as EvalMode;
    if (!VALID_MODES.includes(mode)) {
      throw new Error(`invalid --mode '${args.mode}'; expected one of ${VALID_MODES.join(" | ")}`);
    }
    if (mode === "record" || mode === "live") {
      if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
        throw new Error(`mode '${mode}' needs GOOGLE_GENERATIVE_AI_API_KEY; none set`);
      }
      const est = ALL.filter((c) => c.usesRecorder).length;
      console.warn(`[eval] ${mode} mode: ~${est} live model call(s) + judge. Ctrl-C to abort.`);
    }
    process.env.EVAL_MODE = mode;
    const run = await runEvals({ cases: ALL, category: args.category as Category | undefined });
    console.log(formatReport(run));
    if (args.json) writeFileSync(args.json, toJSON(run));
    if (run.failures || run.errors) process.exit(1);
  },
});

// `pnpm eval -- --mode record` forwards a leading `--` into argv, which citty
// treats as an end-of-flags marker. Strip one leading `--` so it parses.
const rawArgs = process.argv.slice(2);
if (rawArgs[0] === "--") rawArgs.shift();

runMain(main, { rawArgs });
