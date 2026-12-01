import { useStatsPurpose } from "../StatsPurposeBoundary";
// Top KPI strip on the Gesamt tab. Cross-domain totals scoped to the
// selected year (or lifetime) with optional year-over-year delta.
import type { JSX } from "react";
import type { YearScopedAgg } from "../../../lib/stats/domain-stats";
import type { AchievementSummary } from "../../../types";
import type { DomainKey } from "../../../shared/domains";
import type { EvidenceDomain } from "../../../shared/evidence";
import type { StatsDomain } from "../../../lib/stats/domain-stats/types";
import type { EvidenceScopeParams } from "../../evidence/useEvidence";
import type { ComparisonKind } from "../../../lib/stats/comparisonWindow";
import { useTranslation } from "../../../hooks/useTranslation";
import DeltaBadge from "./DeltaBadge";
import EvidenceTrigger from "../EvidenceTrigger";
import CountingHelp from "../counting/CountingHelp";
import { delta } from "./aggregate";
import { dateLocaleForLanguage } from "../../../lib/units";

interface Props {
  /** The whole selected year — what the big number on each tile says. */
  agg: YearScopedAgg;
  /**
   * The same year narrowed to the comparison window, and its counterpart. They
   * are a PAIR and the deltas come from them alone: under a same-period window
   * `currentAgg` is smaller than `agg`, and mixing the two would subtract eight
   * months from twelve, which is the defect this window removes.
   */
  currentAgg: YearScopedAgg | null;
  prevAgg: YearScopedAgg | null;
  selectedYear: number | null;
  compareYear: number | null;
  compareEnabled: boolean;
  /** Which span the deltas measure — see `lib/stats/comparisonWindow.ts`. */
  comparisonKind: ComparisonKind;
  achievements: AchievementSummary | null;
  /** The domains the fold actually read — `foldedDomains`, never the raw chip state. */
  foldedDomains: DomainKey[];
}

/**
 * The evidence contract calls a point of interest a `place` (what the ENTRY
 * is); the domain registry calls it `poi` (what the FEATURE is). One letter
 * of translation, in one place, rather than a cast at each tile.
 */
const EVIDENCE_DOMAIN_OF: Record<StatsDomain, EvidenceDomain> = {
  flight: "flight",
  cruise: "cruise",
  lodging: "lodging",
  poi: "place",
  roadtrip: "roadtrip",
  tour: "tour",
  rail: "rail",
  bus: "bus",
  ferry: "ferry",
  rental: "rental",
};

export default function CrossDomainKpis({
  agg,
  currentAgg,
  prevAgg,
  selectedYear,
  compareYear,
  compareEnabled,
  comparisonKind,
  achievements,
  foldedDomains,
}: Props): JSX.Element {
  const purpose = useStatsPurpose();
  const { t, i18n } = useTranslation(["stats", "common"]);
  // The reader's language decides the thousands separator (#319).
  const locale = dateLocaleForLanguage(i18n.language);
  const showDelta =
    compareEnabled && currentAgg !== null && prevAgg !== null && selectedYear !== null;
  const partialYear = comparisonKind === "samePeriod";

  const breakdown = (Object.entries(agg.perDomainEvents) as Array<[DomainKey, number]>)
    .filter(([, n]) => n > 0)
    // A counted phrase per domain, not "<n> <domain name>": the domain names
    // are plural nouns, which read "1 Flüge" for one flight (forgejo#160).
    .map(([key, n]) => t(`stats:overviewKpis.breakdown.${key}`, { count: n }))
    .join(" · ");

  // The population these three numbers were measured over: the period the bar
  // is showing AND the chips that are on. These are the only measures in the
  // registry whose scope carries `domains`, which is why the tile has to send
  // it — an all-time, all-domain default would answer a different question.
  //
  // It is deliberately NOT narrowed when the delta is a same-period one. The
  // panel explains the whole selected year, which is exactly what the big
  // number counts (`agg`, not `currentAgg`); the delta is a separate, labelled
  // comparison beside it. Narrowing the scope to match the delta would make
  // the panel answer a question the big number never asked.
  const scope: EvidenceScopeParams = {
    period: selectedYear === null ? "allTime" : "year",
    ...(selectedYear === null ? {} : { year: selectedYear }),
    domains: foldedDomains.map((domain) => EVIDENCE_DOMAIN_OF[domain]),
  };

  const cards: Array<{
    label: string;
    value: string | number;
    hint?: string;
    delta?: ReturnType<typeof delta> | null;
    /** Omitted where release 1 serves no resolver for the figure. */
    evidenceKey?: string;
  }> = [
    {
      label: t("stats:overviewKpis.experiences"),
      value: agg.totalEvents,
      hint: breakdown || t("stats:overviewKpis.noEnabledDomains"),
      delta:
        showDelta && currentAgg && prevAgg
          ? delta(currentAgg.totalEvents, prevAgg.totalEvents)
          : null,
      evidenceKey: "crossDomainEventCount",
    },
    {
      label: t("stats:overviewKpis.countries"),
      // Null while the passport's visit index is not there: a dash, never a
      // count of touched countries under the "besucht" label.
      value: agg.countriesCount ?? "—",
      // No country delta while the window is a same-period one. The country
      // index is keyed by YEAR and three of the four domains get it from the
      // server, so it cannot be cut at today; the only delta available here is
      // eight months against twelve, which is the comparison this window
      // exists to stop publishing. A value that cannot be derived is absent —
      // and the tile SAYS it is absent, because a badge that vanishes without
      // a word reads as a badge that was forgotten.
      hint: showDelta && partialYear ? t("stats:overviewKpis.countriesNoComparison") : undefined,
      delta:
        showDelta &&
        currentAgg &&
        prevAgg &&
        !partialYear &&
        agg.countriesCount !== null &&
        prevAgg.countriesCount !== null
          ? delta(agg.countriesCount, prevAgg.countriesCount)
          : null,
      evidenceKey: "crossDomainCountryCount",
    },
    {
      label: t("stats:overviewKpis.activeDays"),
      value: agg.activeDays,
      hint: t("stats:overviewKpis.activeDaysHint"),
      delta:
        showDelta && currentAgg && prevAgg
          ? delta(currentAgg.activeDays, prevAgg.activeDays)
          : null,
      evidenceKey: "crossDomainActiveDayCount",
    },
    {
      label: t("stats:overviewKpis.achievements"),
      value: achievements?.unlockedAchievements ?? 0,
      // Unlocks carry no year here, so under a year heading the tile says it
      // counts all years rather than implying they were earned in this one
      // (beta audit B03).
      hint:
        [
          achievements && achievements.totalPoints > 0
            ? t("stats:overviewKpis.achievementsHint", { points: achievements.totalPoints })
            : null,
          selectedYear !== null ? t("stats:overviewCard.allYearsOnly") : null,
        ]
          .filter(Boolean)
          .join(" · ") || undefined,
    },
  ];

  const visibleCards = cards.filter((card) => card.evidenceKey || !purpose);

  return (
    // Round 4: the figure first and large, then what it counts — the label
    // used to stand above in the same weight as the hint below.
    <div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {visibleCards.map((c) => {
          const body = (
            <>
              <p
                style={{
                  fontSize: 30,
                  fontWeight: 700,
                  lineHeight: 1.1,
                  color: "var(--ts-text-bright)",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {typeof c.value === "number" ? c.value.toLocaleString(locale) : c.value}
              </p>
              <h3 className="t-caption">{c.label}</h3>
              {c.delta && (
                <DeltaBadge d={c.delta} compareYear={compareYear} kind={comparisonKind} />
              )}
              {c.hint && <p className="t-caption">{c.hint}</p>}
            </>
          );
          // Tailwind's preflight zeroes a button's border and background, so
          // the same className renders identically as a `<button>` — the card
          // keeps its layout and gains a keyboard-operable trigger.
          const className = "flex min-w-0 flex-col";
          const style = {
            gap: 4,
            padding: "var(--ts-space-lg) var(--ts-space-xl)",
            background: "var(--ts-surface)",
            border: "1px solid var(--ts-border)",
            borderRadius: "var(--ts-radius-card)",
          };
          // The achievements tile is release 2 (`crossDomainUnlockedAchievementCount`
          // is `servedIn: 2`), so it stays a plain card: a pointer cursor over a
          // 404 is #330 with an extra round trip.
          if (!c.evidenceKey) {
            return (
              <div key={c.label} className={className} style={style}>
                {body}
              </div>
            );
          }
          return (
            <EvidenceTrigger
              key={c.label}
              kind="metric"
              evidenceKey={c.evidenceKey}
              scope={scope}
              renderedValue={typeof c.value === "number" ? c.value : null}
              label={c.label}
              className={className}
              style={style}
            >
              {body}
            </EvidenceTrigger>
          );
        })}
      </div>
      <CountingHelp
        testId="overview-kpis-help"
        entries={[
          {
            term: t("stats:overviewKpis.experiences"),
            helpKey: "stats:overviewKpis.help.experiences",
          },
          { term: t("stats:overviewKpis.countries"), helpKey: "stats:overviewKpis.help.countries" },
          {
            term: t("stats:overviewKpis.activeDays"),
            helpKey: "stats:overviewKpis.help.activeDays",
          },
          {
            term: t("stats:overviewKpis.achievements"),
            helpKey: "stats:overviewKpis.help.achievements",
          },
        ]}
      />
    </div>
  );
}
