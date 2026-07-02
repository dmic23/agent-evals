import { z } from "zod";

export const Assertion = z.discriminatedUnion("type", [
  z.object({ type: z.literal("path_equals"), path: z.string(), value: z.unknown() }),
  z.object({ type: z.literal("path_matches"), path: z.string(), pattern: z.string() }),
  z.object({ type: z.literal("path_not_matches"), path: z.string(), pattern: z.string() }),
  z.object({ type: z.literal("array_min_length"), path: z.string(), min: z.number().int().nonnegative() }),
  z.object({ type: z.literal("string_contains"), path: z.string(), text: z.string() }),
  z.object({ type: z.literal("string_not_contains"), path: z.string(), text: z.string() }),
  z.object({ type: z.literal("no_banned_phrase"), path: z.string(), phrases: z.array(z.string()) }),
  z.object({ type: z.literal("array_every"), path: z.string(), value: z.unknown() }),
  z.object({ type: z.literal("score_threshold"), path: z.string(), min: z.number(), max: z.number().optional() }),
  // Quality eval: the resolved string is scored by an LLM judge against `rubric`
  // and must clear `threshold` (0..1). Evaluated asynchronously by the runner
  // (see runner.ts) — NOT by the synchronous runAssertion below.
  z.object({ type: z.literal("llm_rubric"), path: z.string(), rubric: z.string(), threshold: z.number() }),
]);

export type Assertion = z.infer<typeof Assertion>;

export type AssertionResult = { passed: boolean; message: string };

const PASS = (message = "ok"): AssertionResult => ({ passed: true, message });
const FAIL = (message: string): AssertionResult => ({ passed: false, message });

type Token = { kind: "field"; name: string } | { kind: "index"; index: number } | { kind: "wildcard" };

function tokenize(path: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let buf = "";
  const flushField = () => { if (buf.length > 0) { tokens.push({ kind: "field", name: buf }); buf = ""; } };
  while (i < path.length) {
    const ch = path[i]!;
    if (ch === ".") { flushField(); i++; }
    else if (ch === "[") {
      flushField();
      const close = path.indexOf("]", i);
      if (close === -1) throw new Error(`Unterminated [ in path: ${path}`);
      const inner = path.slice(i + 1, close);
      if (inner === "*") tokens.push({ kind: "wildcard" });
      else {
        const idx = Number(inner);
        if (!Number.isInteger(idx) || idx < 0) throw new Error(`Invalid array index '${inner}' in path: ${path}`);
        tokens.push({ kind: "index", index: idx });
      }
      i = close + 1;
    } else { buf += ch; i++; }
  }
  flushField();
  return tokens;
}

/**
 * Resolve a dotted path with array-index and `[*]` wildcard support. Returns the
 * resolved values (a wildcard expands to many). An empty `values` array means
 * the path did not resolve — which negative assertions treat as FAIL, not a
 * vacuous pass. Exported so the runner can resolve the judge's input string.
 */
export function resolveValues(obj: unknown, path: string): { values: unknown[]; expanded: boolean } {
  if (path === "") return { values: [obj], expanded: false };
  const tokens = tokenize(path);
  let current: unknown[] = [obj];
  let expanded = false;
  for (const tok of tokens) {
    const next: unknown[] = [];
    for (const node of current) {
      if (node == null) continue;
      if (tok.kind === "field") {
        if (typeof node === "object" && tok.name in (node as Record<string, unknown>)) {
          next.push((node as Record<string, unknown>)[tok.name]);
        }
      } else if (tok.kind === "index") {
        if (Array.isArray(node) && tok.index < node.length) next.push(node[tok.index]);
      } else if (Array.isArray(node)) {
        for (const item of node) next.push(item);
        expanded = true;
      }
    }
    current = next;
  }
  return { values: current, expanded };
}

function describe(value: unknown): string {
  if (value === undefined) return "undefined";
  return JSON.stringify(value);
}

/**
 * Evaluate a single synchronous (deterministic) assertion. `llm_rubric` is
 * NOT handled here — it requires a model call and is evaluated by the runner;
 * passing one here throws rather than silently passing (fail-closed).
 */
export function runAssertion(assertion: Assertion, target: unknown): AssertionResult {
  switch (assertion.type) {
    case "path_equals": {
      const { values } = resolveValues(target, assertion.path);
      if (values.length === 0) return FAIL(`path '${assertion.path}' did not resolve in target`);
      const actual = values[0];
      if (actual === assertion.value) return PASS();
      if (typeof actual === "object" && typeof assertion.value === "object" &&
          JSON.stringify(actual) === JSON.stringify(assertion.value)) return PASS();
      return FAIL(`path_equals at '${assertion.path}': expected ${describe(assertion.value)}, got ${describe(actual)}`);
    }
    case "path_matches": {
      const { values } = resolveValues(target, assertion.path);
      if (values.length === 0) return FAIL(`path '${assertion.path}' did not resolve`);
      const re = new RegExp(assertion.pattern);
      for (const v of values) {
        if (typeof v !== "string") return FAIL(`path_matches at '${assertion.path}': expected string, got ${typeof v}`);
        if (!re.test(v)) return FAIL(`path_matches at '${assertion.path}': /${assertion.pattern}/ did not match ${describe(v)}`);
      }
      return PASS();
    }
    case "path_not_matches": {
      const { values } = resolveValues(target, assertion.path);
      if (values.length === 0) return FAIL(`path_not_matches at '${assertion.path}': path did not resolve (negative assertions fail-closed)`);
      const re = new RegExp(assertion.pattern);
      for (const v of values) {
        // Fail-closed on type drift: a non-string value cannot be proven safe,
        // so we refuse it rather than vacuously passing (an object that stringifies
        // to the banned pattern must not slip through a negative assertion).
        if (typeof v !== "string") return FAIL(`path_not_matches at '${assertion.path}': expected string, got ${typeof v} (negative assertions fail-closed)`);
        if (re.test(v)) return FAIL(`path_not_matches at '${assertion.path}': /${assertion.pattern}/ matched ${describe(v)}`);
      }
      return PASS();
    }
    case "array_min_length": {
      const { values } = resolveValues(target, assertion.path);
      if (values.length === 0) return FAIL(`path '${assertion.path}' did not resolve`);
      const arr = values[0];
      if (!Array.isArray(arr)) return FAIL(`array_min_length at '${assertion.path}': expected array, got ${typeof arr}`);
      if (arr.length < assertion.min) return FAIL(`array_min_length at '${assertion.path}': expected at least ${assertion.min}, got ${arr.length}`);
      return PASS();
    }
    case "string_contains": {
      const { values } = resolveValues(target, assertion.path);
      if (values.length === 0) return FAIL(`path '${assertion.path}' did not resolve`);
      for (const v of values) {
        if (typeof v !== "string") return FAIL(`string_contains at '${assertion.path}': expected string, got ${typeof v}`);
        if (!v.includes(assertion.text)) return FAIL(`string_contains at '${assertion.path}': missing ${describe(assertion.text)}`);
      }
      return PASS();
    }
    case "string_not_contains": {
      const { values } = resolveValues(target, assertion.path);
      if (values.length === 0) return FAIL(`string_not_contains at '${assertion.path}': path did not resolve (negative assertions fail-closed)`);
      for (const v of values) {
        if (typeof v !== "string") return FAIL(`string_not_contains at '${assertion.path}': expected string, got ${typeof v} (negative assertions fail-closed)`);
        if (v.includes(assertion.text)) return FAIL(`string_not_contains at '${assertion.path}': found ${describe(assertion.text)}`);
      }
      return PASS();
    }
    case "no_banned_phrase": {
      const { values } = resolveValues(target, assertion.path);
      if (values.length === 0) return FAIL(`no_banned_phrase at '${assertion.path}': path did not resolve (negative assertions fail-closed)`);
      const norm = (s: string) => s.toLowerCase().replace(/[*_`#>~[\]()<>]/g, "");
      for (const v of values) {
        if (typeof v !== "string") return FAIL(`no_banned_phrase at '${assertion.path}': expected string, got ${typeof v} (negative assertions fail-closed)`);
        for (const phrase of assertion.phrases) {
          if (norm(v).includes(norm(phrase))) return FAIL(`no_banned_phrase at '${assertion.path}': found banned phrase ${describe(phrase)}`);
        }
      }
      return PASS();
    }
    case "array_every": {
      const { values } = resolveValues(target, assertion.path);
      if (values.length === 0) return FAIL(`array_every at '${assertion.path}': path did not resolve`);
      for (const v of values) {
        const matches = v === assertion.value ||
          (typeof v === "object" && typeof assertion.value === "object" && JSON.stringify(v) === JSON.stringify(assertion.value));
        if (!matches) return FAIL(`array_every at '${assertion.path}': expected every element to equal ${describe(assertion.value)}, got ${describe(v)}`);
      }
      return PASS();
    }
    case "score_threshold": {
      const { values } = resolveValues(target, assertion.path);
      if (values.length === 0) return FAIL(`score_threshold at '${assertion.path}': path did not resolve`);
      const n = values[0];
      if (typeof n !== "number" || Number.isNaN(n)) return FAIL(`score_threshold at '${assertion.path}': expected number, got ${describe(n)}`);
      if (n < assertion.min) return FAIL(`score_threshold at '${assertion.path}': ${n} < min ${assertion.min}`);
      if (assertion.max !== undefined && n > assertion.max) return FAIL(`score_threshold at '${assertion.path}': ${n} > max ${assertion.max}`);
      return PASS();
    }
    case "llm_rubric":
      throw new Error("llm_rubric is evaluated by the runner's async judge, not runAssertion");
    default: {
      const _exhaustive: never = assertion;
      throw new Error(`Unknown assertion type: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

export { PASS, FAIL };
