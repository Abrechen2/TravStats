import { useTranslation } from "../../hooks/useTranslation";
import type { PlanState } from "../../lib/api/travplan";
import { flightCodes } from "./flightCodes";

/** Booking endpoints help orient the reader but do not imply route stops or visits. */
export function FlightOrientation({ state }: { state: PlanState }) {
  const { t } = useTranslation("travplan");
  if (state.stations.length || state.shape !== "route") return null;
  const excluded = new Set(
    state.items
      .filter((i) => i.execution === "skipped" || i.execution === "cancelled")
      .map((i) => i.bookingId)
  );
  const flights = state.bookings.filter((b) => b.kind === "flight" && !excluded.has(b.id));
  if (!flights.length) return null;
  return (
    <div className="t-body">
      {flights.map((b) => {
        const { from, to, complete } = flightCodes(b);
        return (
          <p key={b.id}>
            {complete ? from.trim().toUpperCase() + " → " + to.trim().toUpperCase() : b.title}
          </p>
        );
      })}
      <p className="t-caption">{t("airport.mapHint")}</p>
    </div>
  );
}
