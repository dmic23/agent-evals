/**
 * Deterministic JSON: object keys sorted recursively so two semantically equal
 * request bodies hash identically regardless of key order. Arrays keep order
 * (order is meaningful). Used by the recorder to derive a stable request hash.
 */
export function stableJSON(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}
