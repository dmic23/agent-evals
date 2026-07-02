# agent-evals — the detailed explanation

This is the deep dive: the problem, the thesis, the architecture, the data flow,
and every design decision with the reasoning behind it. The [README](../README.md)
is the quickstart; this is what to read when you want to understand *why* it's
shaped the way it is. [llms.txt](../llms.txt) is the agent-readable map.

---

## 1. The problem

Testing code that calls an LLM forces an awkward choice, and most teams pick badly:

- **Hit the provider on every test run.** Now your CI is flaky (the model is
  non-deterministic), slow (network + inference latency), costs money on every
  push, and — worst — a green run only tells you *the provider was up and behaved
  today*. It does not tell you your own code is correct, and it can go red for
  reasons that have nothing to do with your change.
- **Mock the provider heavily.** Now your tests are fast and deterministic, but
  they assert against a fiction you wrote. You've stopped testing the integration
  at all; a real schema-shape bug or a parsing regression sails straight through.

The mistake underneath both is treating "is my code correct?" and "is the model
good?" as one question. They are different questions with different answers,
different cadences, and different costs. They deserve different machinery.

## 2. The thesis: contract evals vs. quality evals

This harness splits evals into two kinds and gives each its own run mode.

- **Contract eval** — *Does my code's contract around the model still hold?*
  Given a known input, does my tool return the right **shape**: the score is a
  number in range, the severity is a valid enum, the required fields are present,
  no error is thrown, no refusal stub leaks out, no banned phrase appears? This is
  deterministic and has nothing to do with whether the model is *smart* — only
  whether my code's handling of it is *correct*. It should run on every push, fast,
  offline, free.
- **Quality eval** — *Is the model's output actually good?* Is the reasoning
  grounded? Is the summary faithful? This is inherently non-deterministic and
  judgment-laden. You run it on demand, you spend tokens, and you accept variance.
  It must **not** gate CI, or your CI becomes a flaky token meter.

Keeping these separate is the entire point. The contract gate gives you the thing
unit tests give everyone else — a fast, trustworthy "did I break it?" signal — for
code that happens to call a model. The quality eval stays available for the
slower, fuzzier question, run when you actually want to ask it.

## 3. The three modes

The split is enforced by three run modes over a single `fetch`-boundary VCR:

| Mode | Deterministic | Network / key | What it answers | On CI? |
|------|:---:|:---:|---|:---:|
| `replay` | yes | no | "does my code's contract still hold?" | **yes — the gate** |
| `record` | — | yes | (regenerates fixtures) | no |
| `live` | no | yes | "has the model/provider drifted?" | no |

- **`replay`** serves previously recorded provider responses from disk. No network,
  no API key, bit-stable. This is what runs in `pnpm test` and in CI.
- **`record`** makes the real provider call exactly once and writes a fixture. You
  run it deliberately, when a prompt/schema/input change has legitimately changed
  the request.
- **`live`** skips the VCR and calls the provider for real. This is the only mode
  that can catch *model drift* (the provider silently changing behavior). It is
  intentionally off the gate because it is non-deterministic and costs tokens.

## 4. Architecture

```
                          ┌────────────────────────────────────────────┐
   pnpm eval --mode X ───▶│ run.ts (CLI)  sets EVAL_MODE, loads cases    │
                          └───────────────┬─────────────────────────────┘
                                          ▼
                          ┌────────────────────────────────────────────┐
                          │ runner.ts  runEvals()                       │
                          │  for each case (serial):                    │
                          │    output = await case.target()             │
                          │    for each assertion:                      │
                          │      sync  → runAssertion()  (assertions.ts) │
                          │      judge → await judge()   (judge.ts)      │
                          └───────────────┬─────────────────────────────┘
                                          ▼ (target & judge call fetch)
                          ┌────────────────────────────────────────────┐
                          │ recorder.ts  withRecorder(mode, fn)         │
                          │  intercepts globalThis.fetch:               │
                          │   replay → read fixtures/<hash>.json (200)  │
                          │   record → real fetch, persist response     │
                          │   live   → real fetch, passthrough          │
                          │  hash = sha256(METHOD pathname + stableJSON │
                          │         (body) with redactions applied)     │
                          └─────────────────────────────────────────────┘
```

Module responsibilities:

- **`recorder.ts`** — the VCR. `hashRequest` computes the canonical key;
  `withRecorder` swaps `globalThis.fetch` for the duration of `fn`. The redaction
  list and all fail-closed guards live here.
- **`canonical.ts`** — `stableJSON`: recursively key-sorted JSON so two bodies that
  differ only in key order hash identically. Arrays keep order (order is meaningful).
- **`assertions.ts`** — the declarative assertion engine and `resolveValues` (the
  dotted-path/`[*]`-wildcard resolver). All synchronous assertion types live here.
- **`judge.ts`** — the LLM-as-judge. `makeJudge` returns a `JudgeFn` bound to a
  provider + mode; `envJudge` binds it to the process env for the CLI.
- **`runner.ts`** — orchestration: runs cases serially, dispatches each assertion
  to either the sync engine or the async judge, aggregates results by category.
- **`provider.ts`** — the single swappable HTTP call to a model API.
- **`report.ts`** / **`run.ts`** — formatting and the CLI.

## 5. Data flow: a record → replay cycle

1. You write an `EvalCase` whose `target()` calls a tool that calls the provider.
2. `pnpm eval --mode record`: the runner calls `target()`. Inside it,
   `withRecorder("record", …)` wraps `fetch`. The real provider call goes out; the
   response is parsed and written to `fixtures/<hash>.json` as
   `{capturedAt, model, requestHash, response}`. If the case has an `llm_rubric`
   assertion, the runner then calls the judge — also through `withRecorder` — and a
   second fixture (the judge's response) is written.
3. The hash is `sha256` of `METHOD pathname` + the key-sorted body with your
   declared volatile fields redacted. The API key is in a header, so it is neither
   in the hash nor in the fixture.
4. `pnpm eval` (replay): `target()` runs again, but now `withRecorder("replay", …)`
   computes the same hash and returns the fixture as a `200` — no network, no key.
   The judge's call resolves to *its* fixture the same way. Both the tool output and
   the judge verdict are now deterministic, so the whole gate is bit-stable offline.
5. Later you change the prompt. The request body changes → the hash changes →
   replay can't find a fixture → it throws `[replay] no fixture for <hash>`. That
   error is the **intended tripwire**: re-run `record`, eyeball the diff, commit the
   new fixture with the code change.

## 6. Design decisions and their rationale

Every one of these is a place a careful reviewer would push. Each is deliberate.

1. **VCR at the `fetch` boundary, not the SDK.** Intercepting `globalThis.fetch`
   means zero coupling to any provider SDK — swap `provider.ts` and the harness is
   unchanged. It also records the *actual wire request/response*, which is what you
   want to pin, rather than an SDK's in-memory objects.
2. **Canonical, redacted request hash.** Hashing a key-sorted, redacted body means
   semantically-identical requests collide (good — one fixture) while meaningful
   changes don't (good — forces a re-record). Redaction is **caller-declared**, not
   hardcoded, because only the caller knows which of their fields are volatile (a
   timestamp, a nonce, a request id).
3. **Fail-closed on record (refuse non-2xx).** Replay always serves a fixture as
   HTTP 200. If `record` were allowed to persist a `429` or `500` body, replay would
   serve that error as a success and a real outage would masquerade as a green test
   forever. So record throws on a non-2xx instead of persisting it.
4. **Negative assertions fail-closed on unresolved paths.** `string_not_contains`,
   `path_not_matches`, and `no_banned_phrase` FAIL when the path doesn't resolve. A
   "must not contain X" check that passes because the field is *absent* is a false
   sense of safety — exactly the kind of silent gap evals exist to prevent.
5. **No silent network fallthrough.** An invalid `--mode`, or a second `withRecorder`
   nesting inside an active one, throws. Both are programmer errors; the dangerous
   failure mode would be quietly making a real network call, so we refuse.
6. **Secrets never enter the hash or fixtures.** The hash uses only
   `METHOD pathname` (query string excluded, so `?key=` can't leak) and the body;
   the key travels as a header; fixtures persist provenance + response only. A CI
   grep asserts no key/header strings appear under `fixtures/`.
7. **The judge runs through the same VCR.** This is what makes a *quality* assertion
   usable on a *deterministic* gate: on replay the judge's verdict is itself a
   fixture. Run `live` when you actually want a fresh judgment.
8. **The judge is dependency-injected.** `runEvals({ judge })` accepts a `JudgeFn`,
   so unit tests pass a fake judge and never touch a network. The default
   (`envJudge`) binds to the process env for the CLI.
9. **Serial case execution.** Cases mutate `globalThis.fetch` via the recorder;
   running them concurrently would interleave the global swap. Serial is correct;
   eval suites are small enough that it's not a bottleneck.
10. **`llm_rubric` is not a synchronous assertion.** It needs a model call, so it's
    handled in the runner, and calling it through the synchronous `runAssertion`
    throws rather than silently degrading. The type system keeps the union exhaustive.

## 7. Extending it

- **Target your provider.** Rewrite the one function in `provider.ts` to call your
  API over `fetch`. Keep the key in a header. Nothing else changes.
- **Add an assertion type.** Add a variant to the `Assertion` discriminated union in
  `assertions.ts`, implement it in `runAssertion` (or, if it needs a model, in the
  runner alongside `llm_rubric`), and add a unit test.
- **Add cases.** A case is `{ id, category, description, target, assertions }`. Set
  `usesRecorder: true` if the target calls a provider. Replace the example domain
  entirely with your own tools.
- **CI.** `.github/workflows/ci.yml` runs `pnpm typecheck`, `pnpm test` (unit tests
  + the replay gate), `pnpm eval`, and the fixtures secret-grep on every push — all
  key-free. Run `--mode live` on a schedule (nightly/weekly) if you want drift
  detection, where flakiness and token cost are acceptable.

## 8. Prior art and honest scope

This is a deliberately small take on an existing category, not a new one:

- **[promptfoo](https://promptfoo.dev)** and **[OpenAI evals](https://github.com/openai/evals)**
  are richer, more general declarative eval runners.
- **[Braintrust](https://braintrust.dev)** is a full hosted platform: datasets,
  scoring, experiment tracking, dashboards, statistical comparison.
- **vitest snapshot tests** cover deterministic outputs for non-LLM code.

What this repo foregrounds that those don't: the **contract/quality split as a
first-class run-mode boundary**, a **key-free offline replay gate** suitable for
any CI, and **fail-closed defaults throughout**. It intentionally omits dataset
management, dashboards, multi-provider abstraction, and significance testing —
adding them would turn it into the products above. When you outgrow the pattern,
the case format is boring on purpose so the migration is easy.

## 9. FAQ

**Isn't replaying a recorded response just testing your mock?** No — the fixture is
a *real* recorded provider response, and the assertions run against your code's full
parse/transform path over it. You're testing your contract against a real wire
payload, frozen. What you're *not* testing in replay is whether the model is still
good today — that's what `live` is for, deliberately separated.

**Why not just set temperature to 0 and call live on CI?** Temperature 0 reduces but
does not eliminate variance, and you still pay latency, tokens, and an external
dependency on every push. The contract question doesn't need a live model at all;
paying for one to answer it is the conflation this harness avoids.

**How do I detect model drift, then?** Run `--mode live` off the critical path
(nightly/weekly, or before a model-version bump). That's the right venue for
non-determinism and cost.

**Why Gemini in the example?** It's just the example domain's provider. The harness
is provider-agnostic; `provider.ts` is one function you swap.
