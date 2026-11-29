import { Link } from "react-router-dom";
import { token } from "../ui";
import { useTranslation } from "../../hooks/useTranslation";
import { formatDayLabel } from "../../lib/format";
import type { Continent, PassportMilestone, PassportNextMilestone } from "../../types/passport";
import { countryName } from "./countryName";

/** The server's `Continent` as the passport's DE/EN continent copy key. */
export const CONTINENT_KEY: Record<Continent, string> = {
  Africa: "africa",
  Antarctica: "antarctica",
  Asia: "asia",
  Europe: "europe",
  "North America": "northAmerica",
  Oceania: "oceania",
  "South America": "southAmerica",
};

/**
 * "Meilensteine" — the first times that matter, replacing the stamps
 * (passport-weltbilanz). Each names its date and source and links its trip.
 */
export function PassportMilestones({
  milestones,
  locale,
}: {
  milestones: readonly PassportMilestone[];
  locale: string;
}): JSX.Element {
  const { t } = useTranslation(["passport"]);
  if (milestones.length === 0) {
    return (
      <p className="text-sm" style={{ color: token("muted") }}>
        {t("passport:milestones.empty")}
      </p>
    );
  }
  const title = (m: PassportMilestone): string => {
    const continent = m.continent ? t(`passport:continentName.${CONTINENT_KEY[m.continent]}`) : "";
    switch (m.kind) {
      case "countryCount":
        return t("passport:milestones.kind.countryCount", { n: m.n });
      case "continent":
        return t("passport:milestones.kind.continent", { n: m.n, continent });
      case "airportCount":
        return t("passport:milestones.kind.airportCount", { n: m.n });
      case "longestTrip":
        return t("passport:milestones.kind.longestTrip", { count: m.days ?? 0 });
      case "farthestPoint":
        return t("passport:milestones.kind.farthestPoint", {
          km: (m.km ?? 0).toLocaleString(locale),
        });
      default:
        return t("passport:milestones.kind.firstOutsideEurope");
    }
  };
  const where = (m: PassportMilestone): string =>
    [
      m.iata,
      m.countryCode ? countryName(m.countryCode, locale) : null,
      m.tripName && m.kind === "longestTrip" ? m.tripName : null,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <ol className="space-y-2" data-testid="passport-milestones">
      {milestones.map((m) => (
        <li
          key={`${m.kind}-${m.n ?? ""}-${m.date}`}
          className="flex gap-3 items-start rounded-xl border p-3"
          style={{ borderColor: token("border") }}
        >
          <span
            className="shrink-0 min-w-[3rem] text-center rounded-lg px-2 py-1 text-sm font-bold"
            style={{
              background: token("pro-bg"),
              color: token("accent"),
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {m.date.slice(0, 4)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{title(m)}</p>
            <p className="text-xs" style={{ color: token("muted") }}>
              {[
                formatDayLabel(m.date, { day: "numeric", month: "short", year: "numeric" }, locale),
                where(m),
                m.evidence
                  ? t("passport:milestones.source", { kind: t(`passport:kinds.${m.evidence}`) })
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          {m.tripId && (
            <Link
              to={`/trips/${m.tripId}`}
              className="shrink-0 inline-flex items-center min-h-[44px] px-3 rounded-lg border text-xs font-semibold"
              style={{ borderColor: token("border-button"), color: token("text") }}
              aria-label={t("passport:milestones.openTrip", { name: m.tripName ?? "" })}
            >
              {t("passport:milestones.trip")}
            </Link>
          )}
        </li>
      ))}
    </ol>
  );
}

/** "Noch offen" — the next milestones still to reach. */
export function PassportNext({ next }: { next: readonly PassportNextMilestone[] }): JSX.Element {
  const { t } = useTranslation(["passport"]);
  if (next.length === 0) {
    return (
      <p className="text-sm" style={{ color: token("muted") }}>
        {t("passport:next.none")}
      </p>
    );
  }
  return (
    <ul className="space-y-2 text-sm" data-testid="passport-next">
      {next.map((n) =>
        n.kind === "continent" ? (
          <li key="continent">
            {t("passport:next.continent", {
              continents: n.continents
                .map((c) => t(`passport:continentName.${CONTINENT_KEY[c]}`))
                .join(", "),
            })}
          </li>
        ) : (
          <li key={n.kind}>
            {t(`passport:next.${n.kind}`, { target: n.target, remaining: n.target - n.current })}
          </li>
        )
      )}
    </ul>
  );
}
