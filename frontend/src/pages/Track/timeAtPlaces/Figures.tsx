import type { JSX } from "react";
import { Link } from "react-router-dom";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { token } from "../../../components/ui/tokens";
import type { TimeAtPlacesStats } from "../../../lib/api/timeAtPlaces";
import CalendarHeat from "./CalendarHeat";
import FigureCard, { AbstainText, CoverageLine } from "./FigureCard";
import HotelBand from "./HotelBand";
import { HOUR_MS, NS, useFormat } from "./useFormat";

const hoursOf = (ms: number) => Math.round((ms / HOUR_MS) * 10) / 10;
const axis = { fill: token("muted"), fontSize: 11 };

/** A thin horizontal bar: `share` of its track, in `color`. */
function Track({ share, color }: { share: number; color: string }): JSX.Element {
  return (
    <div
      aria-hidden="true"
      style={{ height: 10, borderRadius: 5, background: token("border"), overflow: "hidden" }}
    >
      <div
        style={{
          width: `${Math.max(0, Math.min(1, share)) * 100}%`,
          height: "100%",
          background: color,
        }}
      />
    </div>
  );
}

/** 1. Office and home per month, side by side; a month without a value has no bar. */
export function OfficeHomeCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, month } = useFormat();
  const office = new Map((s.office.value?.months ?? []).map((m) => [m.month, m.ms]));
  const home = new Map((s.home.value?.months ?? []).map((m) => [m.month, m.ms]));
  const months = [...new Set([...office.keys(), ...home.keys()])].sort();
  const data = months.map((m) => ({
    label: month(m),
    office: office.has(m) ? hoursOf(office.get(m)!) : null,
    home: home.has(m) ? hoursOf(home.get(m)!) : null,
  }));
  const reason = s.office.reason && s.home.reason ? s.office.reason : null;
  return (
    <FigureCard
      id="officeHome"
      title={t(`${NS}.officeHome.title`)}
      info={t(`${NS}.officeHome.info`)}
      reason={reason}
      coverage={s.office.coverage}
      days={[...new Set([...s.office.days, ...s.home.days])].sort()}
    >
      <div style={{ width: "100%", height: 260 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={token("border")} />
            <XAxis dataKey="label" tick={axis} tickLine={false} stroke={token("muted")} />
            <YAxis tick={axis} tickLine={false} stroke={token("muted")} unit=" h" />
            <Tooltip />
            {s.office.value ? (
              <Bar dataKey="office" name={t(`${NS}.officeHome.office`)} fill={token("accent")} />
            ) : null}
            {s.home.value ? (
              <Bar dataKey="home" name={t(`${NS}.officeHome.home`)} fill={token("info")} />
            ) : null}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ul
        className="flex flex-wrap t-caption"
        style={{ gap: 12, margin: 0, padding: 0, listStyle: "none" }}
      >
        <li style={{ color: token("accent") }}>■ {t(`${NS}.officeHome.office`)}</li>
        <li style={{ color: token("info") }}>■ {t(`${NS}.officeHome.home`)}</li>
      </ul>
      {!s.office.value && s.office.reason ? <AbstainText reason={s.office.reason} /> : null}
      {!s.home.value && s.home.reason ? <AbstainText reason={s.home.reason} /> : null}
    </FigureCard>
  );
}

/** 2. The four purpose classes as a ring; the purposes sit under it. */
export function BudgetCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h } = useFormat();
  const v = s.budget.value;
  const parts = v
    ? ([
        ["business", v.business, token("accent")],
        ["private", v.private, token("info")],
        ["mixed", v.mixed, token("warn")],
        ["unknown", v.unknown, token("border")],
      ] as const)
    : [];
  return (
    <FigureCard
      id="budget"
      title={t(`${NS}.budget.title`)}
      info={t(`${NS}.budget.info`)}
      {...s.budget}
    >
      {v && v.totalMs > 0 ? (
        <>
          <div style={{ width: "100%", height: 200 }}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={parts.map(([k, ms]) => ({ name: t(`${NS}.budget.${k}`), value: ms }))}
                  dataKey="value"
                  innerRadius="60%"
                  outerRadius="90%"
                  stroke="none"
                >
                  {parts.map(([k, , color]) => (
                    <Cell key={k} fill={color} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul
            className="flex flex-col"
            style={{ gap: 2, margin: 0, padding: 0, listStyle: "none" }}
          >
            {parts.map(([k, ms, color]) => (
              <li key={k} className="t-body flex justify-between">
                <span>
                  <span style={{ color }}>■</span> {t(`${NS}.budget.${k}`)}
                </span>
                <span className="tabular-nums">{h(ms)}</span>
              </li>
            ))}
            {v.purposes.map((p) => (
              <li key={p.key} className="t-caption flex justify-between">
                <span>
                  {p.label ?? t(`${NS}.budget.builtin`, { key: p.key.replace("builtin:", "") })}
                </span>
                <span className="tabular-nums">{h(p.ms)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : v ? (
        <AbstainText reason="noData" />
      ) : null}
    </FigureCard>
  );
}

/** 3. Commute against office time, the minutes per office hour big. */
export function CommuteCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h, num } = useFormat();
  const v = s.commute.value;
  const top = v ? Math.max(v.commuteMs, v.officeMs, 1) : 1;
  return (
    <FigureCard
      id="commute"
      title={t(`${NS}.commute.title`)}
      info={t(`${NS}.commute.info`)}
      {...s.commute}
    >
      {v ? (
        <>
          <div className="flex items-baseline" style={{ gap: 6 }}>
            <span className="tabular-nums" style={{ fontSize: 40, fontWeight: 600 }}>
              {v.minutesPerOfficeHour === null ? "—" : num(v.minutesPerOfficeHour)}
            </span>
            <span className="t-caption">{t(`${NS}.commute.unit`)}</span>
          </div>
          {v.minutesPerOfficeHour === null ? (
            <p className="t-caption" style={{ margin: 0 }}>
              {t(`${NS}.short.noData`)}
            </p>
          ) : null}
          {(
            [
              ["travel", v.commuteMs, token("warn")],
              ["office", v.officeMs, token("accent")],
            ] as const
          ).map(([k, ms, color]) => (
            <div key={k} className="flex flex-col" style={{ gap: 2 }}>
              <div className="t-caption flex justify-between">
                <span>{t(`${NS}.commute.${k}`)}</span>
                <span className="tabular-nums">{h(ms)}</span>
              </div>
              <Track share={ms / top} color={color} />
            </div>
          ))}
          <p className="t-caption" style={{ margin: 0 }}>
            {t(`${NS}.commute.total`, { count: v.legs })}
          </p>
        </>
      ) : null}
    </FigureCard>
  );
}

/** 4. Ranked bars per customer. */
export function CustomersCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h } = useFormat();
  const v = s.customers.value;
  const ranked = v ? [...v.customers].sort((a, b) => b.ms - a.ms) : [];
  const top = Math.max(1, ...ranked.map((c) => c.ms));
  return (
    <FigureCard
      id="customers"
      title={t(`${NS}.customers.title`)}
      info={t(`${NS}.customers.info`)}
      {...s.customers}
    >
      {v ? (
        <ol className="flex flex-col" style={{ gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
          {ranked.map((c) => (
            <li
              key={c.name}
              data-testid="tap-customer-row"
              className="flex flex-col"
              style={{ gap: 2 }}
            >
              <div className="t-body flex flex-wrap justify-between" style={{ gap: 8 }}>
                <span>{c.name}</span>
                <span className="t-caption tabular-nums">
                  {h(c.ms)} · {t(`${NS}.office.daysShort`, { count: c.days })} ·{" "}
                  {t(`${NS}.customers.visits`, { count: c.sessions })}
                </span>
              </div>
              <Track share={c.ms / top} color={token("domain-poi")} />
            </li>
          ))}
        </ol>
      ) : null}
    </FigureCard>
  );
}

/** 5. A band per hotel stay: booked span against measured presence. */
export function HotelsCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t } = useFormat();
  const f = s.hotels;
  return (
    <FigureCard id="hotels" title={t(`${NS}.hotels.title`)} info={t(`${NS}.hotels.info`)} {...f}>
      {f.value ? (
        <>
          <HotelBand stays={f.stays} />
          <p className="t-caption" style={{ margin: 0 }}>
            {t(`${NS}.hotels.legend`)}
          </p>
        </>
      ) : null}
    </FigureCard>
  );
}

/** 6. Private share of each business trip. */
export function TripPrivateCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h } = useFormat();
  const f = s.tripPrivate;
  return (
    <FigureCard
      id="tripPrivate"
      title={t(`${NS}.tripPrivate.title`)}
      info={t(`${NS}.tripPrivate.info`)}
      {...f}
    >
      {f.value ? (
        <ul className="flex flex-col" style={{ gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
          {f.trips.map((tr) => (
            <li
              key={tr.tripId}
              data-testid="tap-trip-row"
              className="flex flex-col"
              style={{ gap: 2 }}
            >
              <div className="t-body flex flex-wrap justify-between" style={{ gap: 8 }}>
                <Link to={`/trips/${tr.tripId}`}>{tr.name}</Link>
                <span className="t-caption tabular-nums">
                  {tr.value
                    ? tr.value.totalMs > 0
                      ? t(`${NS}.tripPrivate.share`, {
                          percent: Math.round((tr.value.privateMs / tr.value.totalMs) * 100),
                          private: h(tr.value.privateMs),
                          total: h(tr.value.totalMs),
                        })
                      : t(`${NS}.short.noData`)
                    : t(`${NS}.short.${tr.reason ?? "noData"}`)}
                </span>
              </div>
              {tr.value && tr.value.totalMs > 0 ? (
                <Track share={tr.value.privateMs / tr.value.totalMs} color={token("info")} />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </FigureCard>
  );
}

/** 7. Favourite places: visits against hours; places without a duration stay off the plot. */
export function HabitsCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t } = useFormat();
  const favs = s.habits.flatMap((x) => x.favourites);
  const plotted = favs.filter((f) => f.ms !== null);
  const visitsOnly = favs.filter((f) => f.ms === null);
  return (
    <FigureCard
      id="habits"
      title={t(`${NS}.habits.title`)}
      info={t(`${NS}.habits.info`)}
      reason={null}
      coverage={s.coverage}
      days={[...new Set(s.habits.flatMap((x) => x.days))].sort()}
    >
      {favs.length === 0 ? (
        <p
          className="t-body"
          style={{ margin: 0, color: "var(--ts-muted)" }}
          data-testid="tap-abstain"
        >
          {t(`${NS}.habits.empty`)}
        </p>
      ) : null}
      {plotted.length ? (
        <div style={{ width: "100%", height: 240 }}>
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 8, right: 16, bottom: 4, left: 0 }}>
              <CartesianGrid stroke={token("border")} />
              <XAxis
                type="number"
                dataKey="visits"
                name={t(`${NS}.habits.visits`)}
                tick={axis}
                allowDecimals={false}
              />
              <YAxis
                type="number"
                dataKey="hours"
                name={t(`${NS}.habits.hours`)}
                tick={axis}
                unit=" h"
              />
              <Tooltip />
              <Scatter
                data={plotted.map((f) => ({
                  name: f.name,
                  visits: f.visits,
                  hours: hoursOf(f.ms!),
                }))}
                fill={token("accent")}
              />
            </ScatterChart>
          </ResponsiveContainer>
        </div>
      ) : null}
      {plotted.length ? (
        <ul
          className="flex flex-col t-caption"
          style={{ gap: 2, margin: 0, padding: 0, listStyle: "none" }}
        >
          {plotted.map((f) => (
            <li key={f.placeId} data-testid="tap-habit-point">
              {f.name}: {t(`${NS}.habits.point`, { visits: f.visits, hours: hoursOf(f.ms!) })}
            </li>
          ))}
        </ul>
      ) : null}
      {visitsOnly.length ? (
        <p className="t-caption" style={{ margin: 0 }} data-testid="tap-habit-visits-only">
          {t(`${NS}.habits.visitsOnly`, {
            list: visitsOnly.map((f) => `${f.name} (${f.visits})`).join(", "),
          })}
        </p>
      ) : null}
    </FigureCard>
  );
}

/** 8. The calendar: where each day's measured time went. */
export function HeatCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t } = useFormat();
  const measured = s.daily.filter((d) => d.measuredMs !== null);
  return (
    <FigureCard
      id="heat"
      title={t(`${NS}.heat.title`)}
      info={t(`${NS}.heat.info`)}
      reason={measured.length ? null : "noData"}
      coverage={s.coverage}
      days={[]}
    >
      <CalendarHeat daily={s.daily} />
      <ul
        className="flex flex-wrap t-caption"
        style={{ gap: 12, margin: 0, padding: 0, listStyle: "none" }}
      >
        <li style={{ color: token("info") }}>■ {t(`${NS}.officeHome.home`)}</li>
        <li style={{ color: token("accent") }}>■ {t(`${NS}.officeHome.office`)}</li>
        <li>□ {t(`${NS}.heat.legendNone`)}</li>
      </ul>
    </FigureCard>
  );
}

export function RecoveryCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h, num } = useFormat();
  const r = s.recovery;
  return (
    <FigureCard
      id="recovery"
      title={t(`${NS}.recovery.title`)}
      info={t(`${NS}.recovery.info`)}
      reason={r.gaps.length ? null : "noData"}
      coverage={s.coverage}
      days={[]}
    >
      <div className="tabular-nums" style={{ fontSize: 28, fontWeight: 600 }}>
        {r.medianGapDays === null ? "—" : num(r.medianGapDays)}
      </div>
      <div className="t-caption">{t(`${NS}.recovery.median`)}</div>
      <ul className="flex flex-col" style={{ gap: 6, margin: 0, padding: 0, listStyle: "none" }}>
        {r.gaps.map((g) => (
          <li key={`${g.afterTripId}-${g.beforeTripId}`} className="flex flex-col">
            <span className="t-body">
              {t(`${NS}.recovery.between`, {
                after: g.afterName,
                before: g.beforeName,
                count: g.gapDays,
              })}
            </span>
            <span className="t-caption">
              {g.value
                ? t(`${NS}.recovery.home`, { home: h(g.value.homeMs) })
                : t(`${NS}.reasons.${g.reason}`)}
            </span>
            <CoverageLine coverage={g.coverage} />
          </li>
        ))}
      </ul>
    </FigureCard>
  );
}
