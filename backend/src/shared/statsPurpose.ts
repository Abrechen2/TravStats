/** Statistics group rule. Mirrored in backend/frontend; purpose is the catalogue's stored kind.
 * An explicit unknown/mixed value never inherits. Trips store their purpose as category.
 */
import { isPurpose, type Purpose } from "./purpose";
import { parsePurposeKey } from "./purposeCatalogue";

export const TRIP_PURPOSE_CATEGORIES: Record<Purpose, string[]> = {
  business: ["business"],
  private: ["private", "vacation", "weekend", "family"],
};

export function statsPurpose(
  own: string | null | undefined,
  tripCategory?: string | null
): Purpose | null {
  if (own != null) {
    if (isPurpose(own)) return own;
    const parsed = parsePurposeKey(own);
    return parsed && parsed.type !== "custom" ? parsed.kind : null;
  }
  return (
    (["business", "private"] as const).find((p) =>
      TRIP_PURPOSE_CATEGORIES[p].includes(tripCategory ?? "")
    ) ?? null
  );
}

/** SQL equivalent: stored purpose is authoritative, including for custom catalogue keys. */
export function statsPurposeWhere(purpose: Purpose, hasOwn = true): Record<string, unknown> {
  const trip = { trip: { is: { category: { in: TRIP_PURPOSE_CATEGORIES[purpose] } } } };
  return hasOwn ? { OR: [{ purpose }, { purpose: null, ...trip }] } : trip;
}
