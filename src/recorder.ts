import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { stableJSON } from "./canonical";

const FIX_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

export type EvalMode = "replay" | "record" | "live";

/**
 * A volatile-field redaction applied to the request body BEFORE hashing, so a
 * clock tick (or a request id) does not bust a fixture but a real prompt or
 * schema change does. This is the generalized version of "mask the date stamp":
 * the caller declares what is volatile for THEIR requests.
 */
export type Redaction = { pattern: RegExp | string; replacement: string };

export type RecorderOptions = { redactions?: Redaction[] };

function applyRedactions(input: string, redactions: Redaction[]): string {
  let out = input;
  for (const r of redactions) {
    const re = typeof r.pattern === "string" ? new RegExp(r.pattern, "g") : r.pattern;
    out = out.replace(re, r.replacement);
  }
  return out;
}

function normalizeBody(body: string, redactions: Redaction[]): string {
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return applyRedactions(body, redactions); }
  return applyRedactions(stableJSON(parsed), redactions);
}

/** sha256 over `METHOD pathname\n<normalized, redacted body>`. The query string
 * is intentionally excluded so an API key passed as `?key=` never enters the
 * hash (and is never persisted — only the response body is). */
export function hashRequest(
  method: string,
  url: string,
  body: string,
  redactions: Redaction[] = [],
): string {
  const u = new URL(url, "https://x");
  const canonical = `${method.toUpperCase()} ${u.pathname}\n${normalizeBody(body, redactions)}`;
  return createHash("sha256").update(canonical).digest("hex");
}

function fixturePath(hash: string): string { return join(FIX_DIR, `${hash}.json`); }

/**
 * Run `fn` with `globalThis.fetch` intercepted, keyed by request hash:
 *   - replay : serve a recorded fixture (no network, no key). Missing fixture = throw.
 *   - record : make the real call once, persist {meta, response}. Refuses to bake a non-2xx.
 *   - live   : pass through to the real network untouched (non-deterministic; off the CI gate).
 *
 * Guarantees, each defending the offline/deterministic contract:
 *   - an invalid mode THROWS rather than silently hitting the network;
 *   - the wrapper refuses to nest (a second active recorder is a bug, not a fallthrough);
 *   - record never persists headers or API keys — only provenance meta + the response body.
 */
export async function withRecorder<T>(
  mode: EvalMode,
  fn: () => Promise<T>,
  opts: RecorderOptions = {},
): Promise<T> {
  if (mode !== "replay" && mode !== "record" && mode !== "live") {
    throw new Error(`withRecorder: invalid mode '${mode}' (expected replay | record | live)`);
  }
  const real = globalThis.fetch;
  if ((real as { __recorderWrapped?: boolean }).__recorderWrapped) {
    throw new Error("withRecorder is already active (no nesting)");
  }
  const redactions = opts.redactions ?? [];

  const wrapped: typeof fetch = async (input, init) => {
    const isRequest = typeof Request !== "undefined" && input instanceof Request;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    const method = init?.method ?? (isRequest ? (input as Request).method : "GET");
    // Fail-closed body extraction. A non-string init.body (Blob, FormData,
    // stream…) can't be canonically hashed, and a `fetch(new Request(url,{...}))`
    // call carries its method/body on the Request, not in `init`. The old code
    // silently hashed both as an empty GET body, collapsing distinct requests
    // onto one fixture. Read the Request body; refuse un-hashable init bodies.
    let body: string;
    if (init?.body != null) {
      if (typeof init.body !== "string") {
        throw new Error("withRecorder: non-string request body is not supported — serialize it to a string before fetch (an un-hashable body would collide fixtures; fail-closed).");
      }
      body = init.body;
    } else if (isRequest) {
      body = await (input as Request).clone().text();
    } else {
      body = "";
    }
    const hash = hashRequest(method, url, body, redactions);

    if (mode === "replay") {
      const fp = fixturePath(hash);
      if (!existsSync(fp)) {
        throw new Error(`[replay] no fixture for ${hash} (${url}). Run \`eval --mode record\`.`);
      }
      const fx = JSON.parse(readFileSync(fp, "utf8"));
      return new Response(JSON.stringify(fx.response), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const res = await real(input, init);

    if (mode === "record") {
      if (!res.ok) {
        // Replay always serves a fixture as HTTP 200; baking a 4xx/5xx body would
        // mask a real failure as a green case. Fail loudly instead.
        throw new Error(`[record] provider returned HTTP ${res.status}; refusing to persist an error response`);
      }
      const text = await res.clone().text();
      const parsed = JSON.parse(text);
      const model =
        typeof (parsed as { model?: unknown })?.model === "string" ? (parsed as { model: string }).model
        : typeof (parsed as { modelVersion?: unknown })?.modelVersion === "string" ? (parsed as { modelVersion: string }).modelVersion
        : null;
      mkdirSync(FIX_DIR, { recursive: true });
      // NEVER persist headers / apiKey — only provenance meta, the hash, and the response body.
      writeFileSync(fixturePath(hash), JSON.stringify({
        capturedAt: new Date().toISOString(),
        model,
        requestHash: hash,
        response: parsed,
      }, null, 2));
    }

    return res;
  };

  (wrapped as { __recorderWrapped?: boolean }).__recorderWrapped = true;
  globalThis.fetch = wrapped;
  try { return await fn(); } finally { globalThis.fetch = real; }
}
