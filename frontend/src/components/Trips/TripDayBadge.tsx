import type { JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import type { Trip } from "../../types";

/**
 * "Tag N von M" from the server's travel-local day (ADR 0004): the date on the wall where the
 * traveller is, so a trip crossing the date line neither repeats nor drops a day. Absent — null
 * when the trip is not under way, missing on an older server — nothing renders and the list
 * keeps today's status pill.
 */
export default function TripDayBadge({
  trip,
}: {
  trip: Pick<Trip, "travelDay">;
}): JSX.Element | null {
  const { t } = useTranslation(["trips"]);
  const day = trip.travelDay;
  if (!day) return null;
  return (
    <span className="t-caption tabular-nums" data-testid="trip-travel-day">
      {t("trips:travelDay.dayOf", { n: day.n, m: day.m })}
    </span>
  );
}
