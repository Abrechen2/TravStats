import type { JSX } from "react";
import { Card } from "../../../components/ui/Card";
import type { AbstainReason, TimeAtPlacesStats } from "../../../lib/api/timeAtPlaces";
import { NS, useFormat } from "./useFormat";

type Kpi = { id: string; label: string; value: string | null; reason: AbstainReason | null };

/**
 * The big numbers on top. A figure that cannot be derived shows "—" and a short
 * reason beside it, never a 0.
 */
export default function Kpis({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h, num } = useFormat();
  const o = s.office.value;
  const hm = s.home.value;
  const ho = s.hotels.value;
  const cu = s.customers.value;
  const co = s.commute.value;
  const items: Kpi[] = [
    {
      id: "officeDays",
      label: t(`${NS}.office.days`),
      value: o ? String(o.days) : null,
      reason: s.office.reason,
    },
    {
      id: "officeHours",
      label: t(`${NS}.office.hours`),
      value: o ? h(o.totalMs) : null,
      reason: s.office.reason,
    },
    {
      id: "home",
      label: t(`${NS}.home.total`),
      value: hm ? h(hm.totalMs) : null,
      reason: s.home.reason,
    },
    {
      id: "nights",
      label: t(`${NS}.hotels.nights`),
      // Booked nights only when every counted stay names them.
      value: ho && ho.nightsKnown ? String(ho.nights) : null,
      reason: ho ? (ho.nightsKnown ? null : "noData") : s.hotels.reason,
    },
    {
      id: "customers",
      label: t(`${NS}.customers.total`),
      value: cu ? h(cu.totalMs) : null,
      reason: s.customers.reason,
    },
    {
      id: "commute",
      label: t(`${NS}.commute.perHour`),
      value:
        co && co.minutesPerOfficeHour !== null
          ? `${num(co.minutesPerOfficeHour)} ${t(`${NS}.commute.unit`)}`
          : null,
      reason: co ? (co.minutesPerOfficeHour === null ? "noData" : null) : s.commute.reason,
    },
  ];
  return (
    <div
      className="grid gap-3"
      style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}
      data-testid="tap-kpis"
    >
      {items.map((k) => (
        <Card key={k.id} data-testid={`tap-kpi-${k.id}`} style={{ minWidth: 0 }}>
          <div className="t-caption">{k.label}</div>
          <div
            className="tabular-nums"
            style={{ fontSize: 32, lineHeight: 1.15, fontWeight: 600 }}
            data-testid={`tap-kpi-${k.id}-value`}
          >
            {k.value ?? "—"}
          </div>
          {k.value === null && k.reason ? (
            <div className="t-caption" style={{ color: "var(--ts-muted)" }}>
              {t(`${NS}.short.${k.reason}`)}
            </div>
          ) : null}
        </Card>
      ))}
    </div>
  );
}
