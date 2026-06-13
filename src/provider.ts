/**
 * A deliberately tiny provider call over `fetch` (Google Gemini's
 * generateContent REST endpoint) so the recorder's fetch-boundary VCR can
 * intercept it with zero SDK coupling. The API key travels as a header, never
 * in the URL or body, so it is neither hashed nor persisted. Swap this one
 * function to target any HTTP LLM API — the harness does not care which.
 */
export type JsonSchema = Record<string, unknown>;

export async function geminiGenerate(opts: {
  apiKey: string;
  model: string;
  system: string;
  user: string;
  schema: JsonSchema;
}): Promise<Record<string, unknown>> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${opts.model}:generateContent`;
  const body = {
    system_instruction: { parts: [{ text: opts.system }] },
    contents: [{ role: "user", parts: [{ text: opts.user }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: opts.schema,
      temperature: 0,
      // gemini-2.5-flash is a thinking model; a structured/capped call must
      // disable thinking or it spends the token budget reasoning and returns
      // empty. (Learned the hard way; see README.)
      thinkingConfig: { thinkingBudget: 0 },
    },
  };
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": opts.apiKey },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`gemini HTTP ${res.status}: ${detail.slice(0, 300)}`);
  }
  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== "string") throw new Error("gemini: no text part in response");
  return JSON.parse(text) as Record<string, unknown>;
}
