import type { JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { useEnabledDomains } from "../../hooks/useEnabledDomains";
import { tripEntryCounts, tripEntryTotal } from "../../lib/tripEntryCount";
import type { Trip } from "../../types";
import { statusPillProps } from "../table/statusPillStyle";

/**
 * The server's travel-local day describes the whole trip (ADR 0004).
 * A partial handover can already have completed every recorded stage.
 * Keep those facts separate without changing the saved record or its dates.
 */
export default function TripDayBadge({ trip }: { trip: Trip }): JSX.Element {
  const { t } = useTranslation(["trips"]);
  const { isEnabled } = useEnabledDomains();
  const day = trip.travelDay;
  const status = day ? "in_progress" : trip.status;
  const stagesCompleted =
    day &&
    trip.status === "completed" &&
    tripEntryTotal(tripEntryCounts(trip, (domain) => domain === "flight" || isEnabled(domain))) > 0;
  return (
    <>
      <span {...statusPillProps(status === "planned" ? "scheduled" : status)}>
        {t(`trips:status.${status}`)}
      </span>
      {day && (
        <span className="t-caption tabular-nums" data-testid="trip-travel-day">
          {t("trips:travelDay.dayOf", { n: day.n, m: day.m })}
        </span>
      )}
      {stagesCompleted && (
        <span className="t-caption whitespace-normal">{t("trips:travelDay.stagesCompleted")}</span>
      )}
    </>
  );
}
