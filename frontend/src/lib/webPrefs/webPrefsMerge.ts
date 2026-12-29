/**
 * Three-way merge of one web-prefs section (forgejo#466).
 *
 * `base` is what this device and the server last agreed on, `local` what this
 * device has now, `server` what the server holds now. Plain objects merge key by
 * key, recursively; arrays and scalars are one value each. A key changed on one
 * side only takes that side; a key changed on both sides to different values
 * takes `localWins ? local : server` — the caller decides that from the instants
 * (the pending edit's against the section's stored stamp).
 *
 * Pure and non-mutating: the result shares no object with its inputs.
 */

/**
 * JSON with object keys sorted, so two equal values compare equal however
 * their keys were ordered — Postgres `jsonb` reorders them on the way back.
 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const same = (a: unknown, b: unknown): boolean =>
  a === b || (a !== undefined && b !== undefined && stableStringify(a) === stableStringify(b));

export const cloneJson = <T>(v: T): T =>
  v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);

/** `undefined` stands for "absent" on every side, and in the result for "remove the key". */
export function threeWayMerge(
  base: unknown,
  local: unknown,
  server: unknown,
  localWins: boolean
): unknown {
  if (same(local, server)) return cloneJson(local);
  if (same(local, base)) return cloneJson(server);
  if (same(server, base)) return cloneJson(local);
  if (isPlainObject(local) && isPlainObject(server)) {
    const baseObject = isPlainObject(base) ? base : {};
    const out: Record<string, unknown> = {};
    const keys = new Set([
      ...Object.keys(local),
      ...Object.keys(server),
      ...Object.keys(baseObject),
    ]);
    for (const key of keys) {
      const merged = threeWayMerge(baseObject[key], local[key], server[key], localWins);
      if (merged !== undefined) out[key] = merged;
    }
    return out;
  }
  return cloneJson(localWins ? local : server);
}
