# AGENTS.md

Guidance for coding agents (and humans) working in this repository. See
[llms.txt](llms.txt) for an ingestion map and [docs/EXPLAINER.md](docs/EXPLAINER.md)
for the full rationale.

## What this is

A record/replay eval harness for LLM tools. Two kinds of eval are kept separate:
**contract** (deterministic, offline, key-free, CI-gated) and **quality**
(LLM-judged, run on demand). It is a small reference implementation, not a
framework — keep it small.

## Commands

| Task | Command | Notes |
|------|---------|-------|
| Install | `pnpm install` | esbuild build is approved in `package.json` (`pnpm.onlyBuiltDependencies`). |
| Replay (CI gate) | `pnpm eval` | Deterministic, offline, **no API key**. Must stay green. |
| Unit tests + gate | `pnpm test` | vitest. |
| Typecheck | `pnpm typecheck` | `tsc --noEmit`, strict. |
| Record fixtures | `pnpm eval --mode record` | Needs `GOOGLE_GENERATIVE_AI_API_KEY`. Run only when a prompt/schema/case legitimately changes a request hash. |
| Live eval | `pnpm eval --mode live` | Real provider call; non-deterministic; never on CI. |

## Conventions

- **TypeScript, ESM, `moduleResolution: Bundler`** — local imports are
  extensionless (`from "./recorder"`). Run with `tsx`; there is no build step.
- **Fail-closed is the house style.** Anything ambiguous should error or FAIL,
  never silently pass or silently hit the network. Preserve: non-2xx fixtures
  refused, negative assertions fail on unresolved paths, invalid mode throws,
  recorder nesting throws.
- **Never persist secrets.** Fixtures store `{capturedAt, model, requestHash,
  response}` only — no headers, no API keys. The request hash excludes the query
  string. If you add provenance, keep this invariant; a CI grep enforces it.
- **Determinism on the gate.** Replay must need no key and no network. If a change
  makes the request body vary at runtime, add a `Redaction` for the volatile field
  rather than disabling the hash check.
- **The judge runs through the VCR.** Don't add a code path that calls a model
  outside `withRecorder`, or replay stops being offline.

## When you change something

- Edited a prompt, a schema, or a `target()`'s request shape? The request hash
  changes → re-run `pnpm eval --mode record` and commit the new fixture(s)
  alongside the code change. A stale fixture surfaces as a `[replay] no fixture`
  error, which is the intended tripwire.
- Added an assertion type? Update the `Assertion` discriminated union in
  `assertions.ts`, handle it in `runAssertion` (or, if it needs a model, in the
  runner like `llm_rubric`), and add a unit test.
- Keep the example domain (`src/example/`, `src/cases/example.cases.ts`) as a
  thin illustration. Real adopters replace it; don't grow it into a product.

## Non-goals

No dataset management, no dashboard, no multi-provider abstraction (swap the one
`provider.ts` function), no statistical-significance testing. Those belong to the
hosted products this repo points to (Braintrust, promptfoo). Resist scope creep.
