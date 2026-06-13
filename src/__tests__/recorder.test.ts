import { describe, it, expect, afterEach } from "vitest";
import { hashRequest, withRecorder } from "../recorder";

const URL_A = "https://api.example.com/v1/generate";

describe("hashRequest", () => {
  it("is stable across object key order (canonical JSON)", () => {
    const a = hashRequest("POST", URL_A, JSON.stringify({ a: 1, b: 2 }));
    const b = hashRequest("POST", URL_A, JSON.stringify({ b: 2, a: 1 }));
    expect(a).toBe(b);
  });
  it("ignores the query string (so an API key in ?key= never enters the hash)", () => {
    const a = hashRequest("POST", `${URL_A}?key=SECRET_A`, JSON.stringify({ x: 1 }));
    const b = hashRequest("POST", `${URL_A}?key=SECRET_B`, JSON.stringify({ x: 1 }));
    expect(a).toBe(b);
  });
  it("applies redactions so a volatile field does not bust the hash", () => {
    const r = [{ pattern: /ts=\d+/g, replacement: "ts=<T>" }];
    const a = hashRequest("POST", URL_A, JSON.stringify({ p: "ts=111" }), r);
    const b = hashRequest("POST", URL_A, JSON.stringify({ p: "ts=999" }), r);
    expect(a).toBe(b);
  });
  it("changes when the meaningful body changes", () => {
    const a = hashRequest("POST", URL_A, JSON.stringify({ prompt: "hello" }));
    const b = hashRequest("POST", URL_A, JSON.stringify({ prompt: "goodbye" }));
    expect(a).not.toBe(b);
  });
});

describe("withRecorder guarantees", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it("throws on an invalid mode rather than hitting the network", async () => {
    await expect(withRecorder("bogus" as never, async () => "x")).rejects.toThrow(/invalid mode/);
  });

  it("refuses to nest", async () => {
    await expect(
      withRecorder("live", async () => {
        return withRecorder("live", async () => "inner");
      }),
    ).rejects.toThrow(/already active/);
  });

  it("replay throws when no fixture exists (never silently passes)", async () => {
    await expect(
      withRecorder("replay", async () => {
        await fetch(URL_A, { method: "POST", body: JSON.stringify({ never: "recorded" }) });
        return "x";
      }),
    ).rejects.toThrow(/no fixture/);
  });

  it("record refuses to persist a non-2xx response", async () => {
    globalThis.fetch = (async () => new Response("rate limited", { status: 429 })) as typeof fetch;
    await expect(
      withRecorder("record", async () => {
        await fetch(URL_A, { method: "POST", body: JSON.stringify({ q: 1 }) });
        return "x";
      }),
    ).rejects.toThrow(/refusing to persist/);
  });

  it("restores the real fetch after running", async () => {
    const before = globalThis.fetch;
    await withRecorder("live", async () => "ok").catch(() => {});
    expect(globalThis.fetch).toBe(before);
  });
});
