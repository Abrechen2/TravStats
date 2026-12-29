import { Tile } from "../../../components/ui";
import { useTranslation } from "../../../hooks/useTranslation";
import type { PlanBooking } from "../../../lib/api/travplan";
import { addDays } from "../../../shared/time";
import { planDay } from "../format";
import { formatMoney, type PlanCtx } from "../planContext";
import { PlanNotice } from "../planLayout";
import { stationDays } from "../route/routeModel";
import { aboard } from "./ferryTiming";
import { samePlace } from "./matchBooking";

/** The exact crossing chosen, including the direction on a return ticket. */
export function FerryReview({
  ctx,
  booking,
  stageId,
}: {
  ctx: PlanCtx;
  booking: PlanBooking;
  stageId?: string;
}) {
  const { t } = useTranslation("travplan");
  const { state, plan } = ctx;
  const stage = state.stages.find((g) => g.id === stageId);
  const from = state.stations.find((s) => s.id === stage?.fromStationId);
  const to = state.stations.find((s) => s.id === stage?.toStationId);
  const previous = state.bookings.find((b) => b.id === stage?.bookingId);
  const scheduled = plan.schedule?.stages.find((s) => s.stageId === stageId);
  const depart =
    scheduled?.departDay ??
    stage?.departDay ??
    previous?.day ??
    (from && stationDays(plan.schedule, from.id).depart);
  const arrive =
    scheduled?.arriveDay ??
    previous?.arrivalDay ??
    (depart && stage?.overnight ? addDays(depart, 1) : null);
  const stamp = (day?: string | null, time?: string | null) =>
    [planDay(day), time].filter(Boolean).join(" · ") || t("ferryReview.unknown");
  const missing = t("ferryReview.unknown");
  const placeChanged =
    from &&
    to &&
    ((booking.originPlace && !samePlace([booking.originPlace], from)) ||
      (booking.place && !samePlace([booking.place], to)));
  const amount =
    previous?.estimate ??
    (previous?.amount != null ? { amount: previous.amount, currency: previous.currency } : null);
  return (
    <div className="flex flex-col" style={{ gap: "var(--ts-space-sm)" }} aria-live="polite">
      <div className="grid grid-cols-1 sm:grid-cols-2" style={{ gap: "var(--ts-space-md)" }}>
        {stage && from && to && (
          <Tile className="min-w-0 break-words">
            <h4 className="t-card-title">{t("ferryReview.planned")}</h4>
            <p className="t-body">
              {from.title} → {to.title}
            </p>
            <p className="t-caption">
              {t("ferryReview.depart", { when: stamp(depart, stage.departTime ?? previous?.time) })}
            </p>
            <p className="t-caption">
              {t("ferryReview.arrive", { when: stamp(arrive, previous?.arrivalTime) })}
            </p>
            {amount && <p className="t-caption">{formatMoney(amount.amount, amount.currency)}</p>}
          </Tile>
        )}
        <Tile className="min-w-0 break-words">
          <h4 className="t-card-title">{t("ferryReview.ticket")}</h4>
          <p className="t-body">
            {booking.originPlace || missing} → {booking.place || missing}
          </p>
          <p className="t-caption">
            {t("ferryReview.depart", { when: stamp(booking.day, booking.time) })}
          </p>
          <p className="t-caption">
            {t("ferryReview.arrive", { when: stamp(booking.arrivalDay, booking.arrivalTime) })}
          </p>
          <p className="t-caption">
            {[
              booking.provider,
              booking.amount !== null && formatMoney(booking.amount, booking.currency),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </Tile>
      </div>
      {placeChanged && <PlanNotice>{t("ferryReview.checkPorts")}</PlanNotice>}
      {stage && (!booking.arrivalDay || !booking.day) && (
        <PlanNotice>{t("ferryReview.incomplete")}</PlanNotice>
      )}
      {stage && aboard(booking, stage) !== stage.overnight && (
        <PlanNotice>
          {t(stage.overnight ? "ferryReview.removeNight" : "ferryReview.addNight")}
        </PlanNotice>
      )}
    </div>
  );
}
