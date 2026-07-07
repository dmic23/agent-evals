# agent-evals

[![ci](https://github.com/dmic23/agent-evals/actions/workflows/ci.yml/badge.svg)](https://github.com/dmic23/agent-evals/actions/workflows/ci.yml)

A small, opinionated eval harness for LLM tools. It keeps two things that are
usually conflated firmly apart:

- **Contract evals** — *does my code's contract around the model still hold?*
  Deterministic, offline, key-free, and fast enough to gate every push.
- **Quality evals** — *is the model's output actually good?* Non-deterministic,
  costs tokens, judged by an LLM, run on demand — **never** on the CI gate.

Most agent test suites blur these and pay for it: they either hit the provider
on every CI run (flaky, slow, costs money, and a green run only means "the model
was up today") or they mock so aggressively they test nothing real. This harness
draws the line explicitly and gives each side its own run mode.

> This is **a pattern plus a reference implementation**, not a framework. It's
> ~500 lines you can read in a sitting and fork. If you want a hosted product
> with dataset management, dashboards, and statistical significance testing, use
> [Braintrust](https://braintrust.dev) or [promptfoo](https://promptfoo.dev) —
> see [Prior art](#prior-art).

## The three modes

| Mode | Deterministic | Network / key | Catches | On CI? |
|------|:---:|:---:|---|:---:|
| `replay` | ✅ | ❌ | your contract regressions (schema parse, scoring, assertion hygiene) | ✅ **the gate** |
| `record` | — | ✅ | (refreshes fixtures) | ❌ |
| `live` | ❌ | ✅ | model / provider drift | ❌ |

A [VCR](https://en.wikipedia.org/wiki/Vcr_\(software\)) intercepts `fetch`,
keyed by a **canonical, redacted request hash**. `record` makes the real call
once and persists `{capturedAt, model, requestHash, response}` — never headers,
never the API key. `replay` serves those fixtures as HTTP 200 with no network
and no key. `live` passes straight through to the provider.

The hash is computed from a **normalized** body (keys sorted, caller-declared
volatile fields redacted), so a clock tick does **not** bust a fixture but a
real prompt or schema edit does — which is exactly the signal to re-`record`.

## Quickstart

```bash
pnpm install
pnpm eval            # replay mode — green, offline, no API key needed
pnpm test            # the same replay gate plus unit tests, via vitest
```

That `pnpm eval` runs against committed fixtures with **no key and no network**.
That's the whole point: a stranger clones the repo and the gate is green in
seconds. To work against a live provider:

```bash
export GOOGLE_GENERATIVE_AI_API_KEY=...   # the example domain uses Gemini
pnpm eval --mode record                   # refresh fixtures after a prompt/schema change
pnpm eval --mode live                      # true model eval — catches drift
```

## What's in the box

```
src/
  recorder.ts   the fetch-boundary VCR + canonical/redacted request hashing
  assertions.ts a path-based assertion engine (dotted paths, [*] wildcards)
  judge.ts      the LLM-as-judge (the quality half), run through the same VCR
  runner.ts     executes cases; evaluates sync assertions + the async judge
  run.ts        the citty CLI (--mode / --category / --json)
  example/      a toy support-ticket triage agent — REPLACE THIS with your tools
  cases/        the eval cases for the example (Layer 1 deterministic + Layer 2 LLM)
fixtures/       recorded provider responses (committed; no secrets)
```

The example domain is a support-ticket triage agent, present only to exercise
the harness. It shows the two layers:

- **`route/*`** — `routeTicket()` is a pure function; a deterministic contract
  case with no model call.
- **`classify/*`** — `classifyTicket()` is an LLM tool returning structured
  output. Its case mixes **contract** assertions (severity is a valid enum;
  no `"as an AI"` boilerplate leaked) with one **quality** assertion
  (`llm_rubric`) that an LLM judge scores against a rubric.

Writing your own evals is a `target()` that returns something and a list of
declarative assertions against it:

```ts
{
  id: "classify/outage-is-severe-and-grounded",
  category: "llm-tool",
  usesRecorder: true,
  target: () => classifyTicket({ ... }),
  assertions: [
    { type: "path_matches", path: "severity", pattern: "^(high|critical)$" },
    { type: "string_not_contains", path: "reasoning", text: "as an AI" },
    { type: "llm_rubric", path: "reasoning", threshold: 0.6,
      rubric: "Cites concrete symptoms from the ticket; invents no absent facts." },
  ],
}
```

## Design decisions that matter (and why)

These are the calls a careful reviewer would pull on — so they're stated, not buried.

- **Fail-closed on record.** `record` refuses to persist a non-2xx response.
  Replay always serves a fixture as HTTP 200, so baking a `429`/`500` body would
  mask a real failure as a permanently-green case. (`recorder.ts`)
- **Negative assertions fail-closed.** `string_not_contains`, `path_not_matches`,
  and `no_banned_phrase` all **FAIL** when the path doesn't resolve — an absent
  field must not vacuously satisfy a "must not contain X" check. (`assertions.ts`)
- **No silent network fallthrough.** An invalid `--mode`, or a recorder that's
  already active (nesting), **throws** rather than quietly making a live call.
- **Keys never touch the hash or the fixtures.** The request hash uses only
  `METHOD pathname\n<body>` (query string excluded), and the API key travels as a
  header. Fixtures persist provenance + response only — verified by a grep in CI.
- **The judge runs through the same VCR.** On `replay` the judge's verdict is
  itself served from a fixture, so the quality assertion is deterministic on the
  gate and only makes a real call under `record`/`live`. (`judge.ts`)
- **Redaction is pluggable, not hardcoded.** Callers declare their volatile
  fields (a timestamp, a request id) as `Redaction[]`; the harness doesn't assume
  your prompt's shape.
- **The judge is injectable.** `runEvals({ judge })` takes a judge function, so
  the runner is unit-tested with a fake judge and never needs a network at test time.

## A worked bug (why the contract gate earns its keep)

A structured-output tool asked a provider to return JSON against a generated
schema. Five *schema-shape* incompatibilities made the call throw in production
(`additionalProperties`, a stray `name` key, an unsupported `effort` key,
validation keywords the API rejects, and a too-long schema needing
truncate-*then*-validate ordering). A `replay` contract case pins the surviving
contract — a real input comes back as a parsed object with the right shape,
never a thrown parse error, never an `"I cannot"` stub — and stays green and
offline on every push. A regression that reintroduced a schema-shape bug would
change the request hash (forcing an honest re-record) or fail the assertions.
That's the class of bug a contract gate catches that a live eval would only
catch *sometimes*, slowly, and for money.

## Prior art

This isn't a new category — it's a deliberately small take on one.
[promptfoo](https://promptfoo.dev) and [OpenAI evals](https://github.com/openai/evals)
are richer declarative eval runners; [Braintrust](https://braintrust.dev) is a
full hosted platform with datasets, scoring, and dashboards; `vitest` snapshot
tests cover deterministic output. What this harness commits to that those don't
foreground: **the contract/quality split as a first-class run-mode boundary**,
a **key-free offline replay gate**, and **fail-closed defaults everywhere**. If
you outgrow it, graduate to one of the above — the case format is intentionally
boring so the migration is too.

## Non-goals (honest scope)

No dataset management, no UI/dashboard, no statistical-significance testing, no
multi-provider abstraction layer (swap the one `provider.ts` function), no
assertion DSL beyond the dozen types in `assertions.ts`. Adding those would make
it the products it points you to. It stays a readable pattern on purpose.

## Documentation

- **[docs/EXPLAINER.md](docs/EXPLAINER.md)** — the detailed deep-dive: problem,
  thesis, architecture diagram, record→replay data flow, every design decision
  with its rationale, how to extend, and an FAQ. Read this if you want the *why*.
- **[AGENTS.md](AGENTS.md)** — conventions and commands for coding agents (and
  humans) working in the repo.
- **[llms.txt](llms.txt)** — an agent-readable map of the repository
  ([llmstxt.org](https://llmstxt.org) format).

## License

MIT

