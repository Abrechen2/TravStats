import type { JSX } from "react";
import { Link } from "react-router-dom";
import StatTile from "../../../components/ui/StatTile";
import { ListRow } from "../../../components/ui/Table";
import { token } from "../../../components/ui/tokens";
import { useTranslation } from "../../../hooks/useTranslation";
import { hoursText, type TimeAtPlacesStats } from "../../../lib/api/timeAtPlaces";
import { appLocale } from "../../../lib/units";
import FigureCard, { AbstainText, CoverageLine } from "./FigureCard";

const NS = "track:timeAtPlaces";

/** The page's helpers: hours in the UI locale and a localised month name. */
function useFormat() {
  const { t, i18n } = useTranslation(["track"]);
  const locale = appLocale(i18n.language);
  const monthName = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  return {
    t,
    h: (ms: number) => t(`${NS}.hours`, { value: hoursText(ms, locale) }),
    month: (m: string) => monthName.format(new Date(`${m}-01T00:00:00Z`)),
    num: (n: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(n),
  };
}

const tiles = "grid gap-2" as const;
const tileGrid = { gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" };

export function OfficeCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h, month } = useFormat();
  const f = s.office;
  const v = f.value;
  return (
    <FigureCard id="office" title={t(`${NS}.office.title`)} info={t(`${NS}.office.info`)} {...f}>
      {v ? (
        <>
          <div className={tiles} style={tileGrid}>
            <StatTile value={v.days} label={t(`${NS}.office.days`)} />
            <StatTile value={h(v.totalMs)} label={t(`${NS}.office.hours`)} />
            <StatTile
              value={v.typicalBlockMs === null ? "—" : h(v.typicalBlockMs)}
              label={t(`${NS}.office.block`)}
            />
          </div>
          <div>
            {v.months.map((m) => (
              <ListRow
                key={m.month}
                dense
                title={month(m.month)}
                trailing={`${t(`${NS}.office.daysShort`, { count: m.days })} · ${h(m.ms)}`}
              />
            ))}
          </div>
        </>
      ) : null}
    </FigureCard>
  );
}

export function HomeCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h } = useFormat();
  const v = s.home.value;
  return (
    <FigureCard id="home" title={t(`${NS}.home.title`)} info={t(`${NS}.home.info`)} {...s.home}>
      {v ? (
        <div className={tiles} style={tileGrid}>
          <StatTile value={h(v.totalMs)} label={t(`${NS}.home.total`)} />
          <StatTile
            value={v.perMeasuredDayMs === null ? "—" : h(v.perMeasuredDayMs)}
            label={t(`${NS}.home.perDay`)}
          />
        </div>
      ) : null}
    </FigureCard>
  );
}

export function HotelsCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h } = useFormat();
  const f = s.hotels;
  return (
    <FigureCard id="hotels" title={t(`${NS}.hotels.title`)} info={t(`${NS}.hotels.info`)} {...f}>
      {f.value ? (
        <>
          <div className={tiles} style={tileGrid}>
            <StatTile value={f.value.nights} label={t(`${NS}.hotels.nights`)} />
            <StatTile value={h(f.value.presenceMs)} label={t(`${NS}.hotels.presence`)} />
          </div>
          <ul
            className="flex flex-col"
            style={{ gap: 4, margin: 0, padding: 0, listStyle: "none" }}
          >
            {f.stays.map((st) => (
              <li
                key={st.stayId}
                className="t-body flex flex-wrap justify-between"
                style={{ gap: 8 }}
              >
                <span>{st.name}</span>
                <span className="t-caption tabular-nums">
                  {st.value
                    ? t(`${NS}.hotels.stayLine`, {
                        nights: st.value.nights ?? "?",
                        presence: h(st.value.presenceMs),
                      })
                    : t(`${NS}.reasons.${st.reason}`)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </FigureCard>
  );
}

export function CustomersCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h } = useFormat();
  const v = s.customers.value;
  return (
    <FigureCard
      id="customers"
      title={t(`${NS}.customers.title`)}
      info={t(`${NS}.customers.info`)}
      {...s.customers}
    >
      {v ? (
        <>
          <StatTile value={h(v.totalMs)} label={t(`${NS}.customers.total`)} />
          <div>
            {v.customers.map((c) => (
              <ListRow
                key={c.name}
                dense
                title={c.name}
                trailing={`${t(`${NS}.office.daysShort`, { count: c.days })} · ${h(c.ms)}`}
              />
            ))}
          </div>
        </>
      ) : null}
    </FigureCard>
  );
}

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
          <div
            className="flex"
            style={{ height: 12, borderRadius: 6, overflow: "hidden" }}
            aria-hidden="true"
          >
            {parts.map(([k, ms, color]) => (
              <span key={k} style={{ width: `${(ms / v.totalMs) * 100}%`, background: color }} />
            ))}
          </div>
          <ul
            className="flex flex-col"
            style={{ gap: 2, margin: 0, padding: 0, listStyle: "none" }}
          >
            {parts.map(([k, ms]) => (
              <li key={k} className="t-body flex justify-between">
                <span>{t(`${NS}.budget.${k}`)}</span>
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
        <ul className="flex flex-col" style={{ gap: 4, margin: 0, padding: 0, listStyle: "none" }}>
          {f.trips.map((tr) => (
            <li
              key={tr.tripId}
              className="t-body flex flex-wrap justify-between"
              style={{ gap: 8 }}
            >
              <Link to={`/trips/${tr.tripId}`}>{tr.name}</Link>
              <span className="t-caption tabular-nums">
                {tr.value
                  ? t(`${NS}.tripPrivate.line`, {
                      private: h(tr.value.privateMs),
                      total: h(tr.value.totalMs),
                    })
                  : t(`${NS}.reasons.${tr.reason}`)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </FigureCard>
  );
}

export function HabitsCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h, num } = useFormat();
  return (
    <FigureCard
      id="habits"
      title={t(`${NS}.habits.title`)}
      info={t(`${NS}.habits.info`)}
      reason={null}
      coverage={s.coverage}
      days={[...new Set(s.habits.flatMap((x) => x.days))].sort()}
    >
      {s.habits.length === 0 ? (
        <p
          className="t-body"
          style={{ margin: 0, color: "var(--ts-muted)" }}
          data-testid="tap-abstain"
        >
          {t(`${NS}.habits.empty`)}
        </p>
      ) : null}
      {s.habits.map((x) => (
        <div key={x.listId} className="flex flex-col" style={{ gap: 4 }}>
          <Link className="t-body" to={`/places/lists/${x.listId}`}>
            {x.name}
          </Link>
          <div className={tiles} style={tileGrid}>
            <StatTile value={x.visits} label={t(`${NS}.habits.visits`)} />
            <StatTile
              value={x.hoursMs === null ? "—" : h(x.hoursMs)}
              label={t(`${NS}.habits.hours`)}
            />
            <StatTile
              value={
                x.revisitDays === null
                  ? "—"
                  : t(`${NS}.habits.daysValue`, { value: num(x.revisitDays) })
              }
              label={t(`${NS}.habits.revisit`)}
            />
          </div>
          {x.favourites.length ? (
            <p className="t-caption" style={{ margin: 0 }}>
              {t(`${NS}.habits.favourites`, {
                list: x.favourites.map((f) => `${f.name} (${f.visits})`).join(", "),
              })}
            </p>
          ) : null}
        </div>
      ))}
    </FigureCard>
  );
}

export function CommuteCard({ s }: { s: TimeAtPlacesStats }): JSX.Element {
  const { t, h, num } = useFormat();
  const v = s.commute.value;
  return (
    <FigureCard
      id="commute"
      title={t(`${NS}.commute.title`)}
      info={t(`${NS}.commute.info`)}
      {...s.commute}
    >
      {v ? (
        <div className={tiles} style={tileGrid}>
          <StatTile
            value={v.minutesPerOfficeHour === null ? "—" : num(v.minutesPerOfficeHour)}
            suffix={t(`${NS}.commute.unit`)}
            label={t(`${NS}.commute.perHour`)}
          />
          <StatTile value={h(v.commuteMs)} label={t(`${NS}.commute.total`, { count: v.legs })} />
        </div>
      ) : null}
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
      <StatTile
        value={r.medianGapDays === null ? "—" : num(r.medianGapDays)}
        label={t(`${NS}.recovery.median`)}
      />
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
