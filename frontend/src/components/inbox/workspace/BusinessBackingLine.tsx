import { useTranslation } from "../../../hooks/useTranslation";
import type { TripSuggestion } from "../../../types/tripSuggestion";

const NS = "dataQuality:inbox.tripSuggestions.backing";

/**
 * What makes a suggestion a business trip (spec 2026-12-01): "Dienstreise" or
 * "Gemischt", the calendar events and plugin visits behind it, and the
 * customers — which stay on the card and never go into the trip name.
 */
export default function BusinessBackingLine({
  backing,
  withLabel = false,
}: {
  backing: Pick<TripSuggestion, "evidence" | "customers" | "mixed" | "purpose">;
  /** Also say "Dienstreise" — where the card has no business mark of its own. */
  withLabel?: boolean;
}) {
  const { t } = useTranslation(["dataQuality"]);
  const { evidence, customers, mixed, purpose } = backing;
  if (!evidence && !mixed) return null;
  const parts = [
    mixed ? t(`${NS}.mixed`) : withLabel && purpose === "business" ? t(`${NS}.business`) : null,
    evidence && evidence.calendar > 0 ? t(`${NS}.calendar`, { count: evidence.calendar }) : null,
    evidence && evidence.plugin > 0 ? t(`${NS}.plugin`, { count: evidence.plugin }) : null,
    customers?.length ? t(`${NS}.customers`, { list: customers.join(", ") }) : null,
  ].filter(Boolean);
  return <p className="t-caption">{parts.join(" · ")}</p>;
}
