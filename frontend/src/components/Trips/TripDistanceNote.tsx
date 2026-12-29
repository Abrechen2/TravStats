import { useTranslation } from "../../hooks/useTranslation";
import { TRIP_LINK_REACH_DAYS, daysOutsideTrip, type DatedTrip } from "../../lib/tripForDate";

interface TripDistanceNoteProps {
  /** The trip chosen in the form, or undefined while none is. */
  trip: DatedTrip | undefined;
  /** The entry's own day (departure, check-in, start). */
  day: string | null | undefined;
}

/**
 * One line under a trip picker when the chosen trip lies more than
 * `TRIP_LINK_REACH_DAYS` from the entry — most often a wrong year on one of
 * the two (forgejo#469). A warning, never a block: a long-planned trip can be
 * linked on purpose.
 */
export default function TripDistanceNote({ trip, day }: TripDistanceNoteProps): JSX.Element | null {
  const { t } = useTranslation(["trips"]);
  if (!trip) return null;
  const away = daysOutsideTrip(trip, day);
  if (away === null || away <= TRIP_LINK_REACH_DAYS) return null;
  return (
    <p
      data-testid="trip-distance-note"
      className="text-xs mt-1"
      style={{ color: "var(--warning, #b45309)" }}
    >
      {t("trips:farFromEntry", { days: TRIP_LINK_REACH_DAYS })}
    </p>
  );
}
