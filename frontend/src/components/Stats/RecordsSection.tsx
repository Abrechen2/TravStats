import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import StatCard from "./StatCard";
import CountingHelp from "./counting/CountingHelp";
import StatsSectionsLoadError from "./StatsSectionsLoadError";
import { airportLabel, formatRecordValue, routeLabel } from "./recordFormat";
import { formatDuration } from "../../lib/format";
import { useTranslation } from "../../hooks/useTranslation";
import { useDisplayFormat } from "../../lib/format";
import { statsApi } from "../../lib/api";
import { logger } from "../../lib/logger";
import { useSettingsStore } from "../../store/settingsStore";
import type { Flight } from "../../types";
import type { FurthestPoint, FurthestPoints, TravelRecord } from "../../types/travelRecords";

/**
 * Rekorde — the seven records `GET /stats/records` derives (forgejo#41, #53).
 *
 * Its own component rather than another block inside `AdvancedStatsPage.tsx`,
 * which is already the largest file on the flight tab: the page mounts it and
 * knows nothing else about it.
 *
 * NOTHING HERE IS DERIVED. The longest flight, the busiest day and the streak
 * are the server's answers, and the Companion asks the same endpoint — a
 * second implementation on this side is precisely the drift the endpoint was
 * written to end. What this file does is the part a JSON body must not do:
 * apply the reader's distance unit, the reader's language and the reader's
 * date format.
 *
 * Cross-domain points open the exact entry when the server supplies it.
 * Each flight record opens its witness flights — the leg, the day's legs,
 * the streak's flights (`evidenceMeasuresFlightWitnesses`, forgejo#256). The
 * record itself is an `extremum`, which release 1 does not serve; the panel
 * counts flights, so only the busiest day — a number of flights — passes its
 * value for the recount.
 *
 * The airport names and the dates come from the flight rows the page has
 * ALREADY loaded, not from a second request and not from the payload: the
 * payload carries codes because a localised name in a shared body is the same
 * mistake as a formatted number. A code the loaded set does not know keeps its
 * code, and a record whose flight is missing simply shows no date. Abstention
 * again, one level down.
 */

interface RecordsSectionProps {
  /** The page's countable flights — read for names and dates only. */
  flights: readonly Flight[];
  /** A reader without a flight tab sees only the cross-domain points on the overview. */
  pointsOnly?: boolean;
}

/** The witness measure behind each record (`evidenceMeasuresFlightWitnesses`). */
const EVIDENCE_KEYS: Record<TravelRecord["id"], string> = {
  "longest-flight": "recordLongestFlight",
  "shortest-flight": "recordShortestFlight",
  "busiest-day": "recordBusiestDay",
  "longest-aloft": "recordLongestAloft",
  "biggest-delay": "recordBiggestDelay",
  northernmost: "recordNorthernmost",
  "longest-streak": "recordLongestStreak",
};

/** Which of the seven this build knows how to draw, in the server's order. */
const KNOWN_IDS = new Set<TravelRecord["id"]>([
  "longest-flight",
  "shortest-flight",
  "busiest-day",
  "longest-aloft",
  "biggest-delay",
  "northernmost",
  "longest-streak",
]);

/** Use the winning row, including when two airports share a latitude. */
function pointEvidence(point: FurthestPoint): { to: string } | undefined {
  const { kind, refId, source } = point;
  const id = kind === "place" || kind === "lodging" ? refId : source?.id;
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(id)) return undefined;
  const segment = id;
  if (kind === "place") return { to: `/places/${segment}` };
  if (kind === "lodging") return { to: `/lodging/${segment}` };
  if (kind === "airport" && source?.kind === "flight") return { to: `/flights/${segment}` };
  if (kind === "port" && source?.kind === "ferry") return { to: `/ferry/${segment}` };
  if (kind === "port" && source?.kind === "cruise") return { to: `/cruises/${segment}` };
  return undefined;
}

export default function RecordsSection({
  flights,
  pointsOnly = false,
}: RecordsSectionProps): JSX.Element | null {
  const { t, i18n } = useTranslation(["stats", "common"]);
  const distanceUnit = useSettingsStore((s) => s.units.distanceUnit);
  const display = useDisplayFormat();

  const [records, setRecords] = useState<TravelRecord[] | null>(null);
  const [points, setPoints] = useState<FurthestPoints | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback((): void => {
    setFailed(false);
    statsApi
      .getRecordsPayload()
      .then((payload) => {
        setRecords(pointsOnly ? [] : payload.records.filter((row) => KNOWN_IDS.has(row.id)));
        setPoints(payload.furthestPoints);
      })
      .catch((err) => {
        // A failed load must never fall through to an empty grid, which reads
        // as "you have no records" — the one thing it does not mean.
        setRecords(null);
        setPoints(null);
        setFailed(true);
        logger.error("Failed to load travel records:", err);
      });
  }, [pointsOnly]);

  useEffect(() => {
    load();
  }, [load]);

  const airportNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const flight of flights) {
      if (flight.depIata && flight.depName) names.set(flight.depIata.toUpperCase(), flight.depName);
      if (flight.arrIata && flight.arrName) names.set(flight.arrIata.toUpperCase(), flight.arrName);
    }
    return names;
  }, [flights]);

  const flightsById = useMemo(() => {
    const byId = new Map<string, Flight>();
    for (const flight of flights) byId.set(flight.id, flight);
    return byId;
  }, [flights]);

  /** A calendar day, read in UTC — "2024-03-07" is a date, not an instant. */
  const calendarDay = (iso: string | undefined): string | null =>
    iso ? display.date(`${iso}T00:00:00Z`, { timeZone: "UTC" }) : null;

  const detailOf = (record: TravelRecord): JSX.Element | string | null => {
    switch (record.id) {
      case "busiest-day":
        // The airport CHAIN, left as codes: five written-out names do not fit
        // a tile, and the chain is read as a route rather than as places.
        return (record.legs ?? []).filter(Boolean).join(" → ") || null;
      case "northernmost":
        return airportLabel(record.airportIata, airportNames);
      case "longest-streak":
        return record.startDate && record.endDate
          ? t("stats:records.range", {
              start: calendarDay(record.startDate),
              end: calendarDay(record.endDate),
            })
          : null;
      default: {
        const route = routeLabel(record, airportNames);
        if (route === null) return null;
        // `durationMinutes` is served on the longest flight and was read by
        // nobody. It belongs beside the distance: "how far" and "how long" are
        // the two halves of what makes a leg the longest one.
        const aloft =
          typeof record.durationMinutes === "number" && record.durationMinutes > 0
            ? formatDuration(record.durationMinutes)
            : null;
        return (
          // The tooltip only where it says something the line does not: with
          // no name resolved, `text` IS the codes and a title repeating them
          // is noise.
          <span title={route.text === route.codes ? undefined : route.codes}>
            {route.text}
            {aloft !== null && ` · ${aloft}`}
          </span>
        );
      }
    }
  };

  /**
   * The point's name, and the airport code when it is an airport. A point with
   * no name (an airport the catalogue lacks) keeps its code; none at all says
   * so rather than staying blank.
   */
  const pointDetail = (point: FurthestPoint): string | null => {
    if (point.kind === "airport") return airportLabel(point.iata, airportNames);
    return point.name;
  };

  const footnoteOf = (record: TravelRecord): JSX.Element | string | null => {
    const flight = record.flightId ? flightsById.get(record.flightId) : undefined;
    const stamp =
      record.date !== undefined
        ? calendarDay(record.date)
        : flight?.departureTime
          ? display.date(flight.departureTime)
          : null;
    const number = record.flightNumber ?? flight?.flightNumber ?? null;
    const parts = [number, stamp].filter((part): part is string => Boolean(part));

    if (!record.flightId) return parts.length > 0 ? parts.join(" · ") : null;

    return (
      <>
        {parts.length > 0 && <span>{parts.join(" · ")} · </span>}
        <Link to={`/flights/${record.flightId}`} className="underline">
          {t("stats:records.openFlight")}
        </Link>
      </>
    );
  };

  const north = points?.northernmost ?? null;
  const south = points?.southernmost ?? null;
  // No point on an older server or an account with no located visits.
  if (pointsOnly && !failed && !north && !south) return null;

  /** "So wird gezählt" for every record (forgejo#256). */
  const pointHelp = [
    {
      term: t("stats:records.names.northernmost"),
      helpKey: "flightStatsHelp:records.northernmost",
    },
    ...(south
      ? [
          {
            term: t("stats:records.names.southernmost"),
            helpKey: "flightStatsHelp:records.southernmost",
          },
        ]
      : []),
  ];
  const help = pointsOnly
    ? pointHelp
    : [
        {
          term: t("stats:records.names.longest-flight"),
          helpKey: "flightStatsHelp:records.longestFlight",
        },
        {
          term: t("stats:records.names.shortest-flight"),
          helpKey: "flightStatsHelp:records.shortestFlight",
        },
        {
          term: t("stats:records.names.busiest-day"),
          helpKey: "flightStatsHelp:records.busiestDay",
        },
        {
          term: t("stats:records.names.longest-aloft"),
          helpKey: "flightStatsHelp:records.longestAloft",
        },
        {
          term: t("stats:records.names.biggest-delay"),
          helpKey: "flightStatsHelp:records.biggestDelay",
        },
        ...pointHelp,
        {
          term: t("stats:records.names.longest-streak"),
          helpKey: "flightStatsHelp:records.longestStreak",
        },
      ];

  const ctx = { distanceUnit, language: i18n.language, t };
  const legacyNorth = records?.find((r) => r.id === "northernmost");
  const shown = records ?? [];
  const cards: TravelRecord[] =
    north && !legacyNorth
      ? [...shown, { id: "northernmost", value: north.lat, unit: "degrees-north" }]
      : shown;

  return (
    <section className="mt-8" aria-labelledby="stats-records-heading">
      <h2
        id="stats-records-heading"
        className="text-3xl font-bold mb-2"
        style={{ color: "var(--text-primary)" }}
      >
        {t("stats:records.title")}
      </h2>
      <p className="text-sm mb-6" style={{ color: "var(--text-muted)" }}>
        {t("stats:records.intro")}
      </p>

      {failed && <StatsSectionsLoadError onRetry={load} />}

      {!failed && records === null && (
        <p className="text-sm" style={{ color: "var(--text-muted)" }}>
          {t("common:loading.default")}
        </p>
      )}

      {/* An empty array is a real answer: the account has no flight a record
          can be derived from. It is not a failure, and it is not zeroes. */}
      {!failed && records !== null && cards.length === 0 && !south && (
        <p className="text-sm" style={{ color: "var(--text-muted)" }}>
          {t("stats:records.empty")}
        </p>
      )}

      {!failed && records !== null && (cards.length > 0 || south) && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {cards.map((record) => {
            const point = record.id === "northernmost" ? north : null;
            // Flight evidence uses the legacy winner. The point can be a port, a place,
            // a stay or a different airport at the same latitude.
            const hasFlightEvidence =
              !point ||
              (point.kind === "airport" &&
                !!point.iata &&
                point.lat === legacyNorth?.value &&
                point.iata === legacyNorth.airportIata);
            return (
              <StatCard
                key={record.id}
                valueSize="md"
                title={t(`stats:records.names.${record.id}`)}
                value={formatRecordValue(point ? { ...record, value: point.lat } : record, ctx)}
                description={
                  (point ? pointDetail(point) : detailOf(record)) ?? t("stats:records.noDetail")
                }
                footnote={point ? null : footnoteOf(record)}
                evidence={
                  !hasFlightEvidence && point
                    ? pointEvidence(point)
                    : {
                        kind: "metric",
                        key: EVIDENCE_KEYS[record.id],
                        scope: { period: "allTime" },
                        renderedValue: record.id === "busiest-day" ? record.value : null,
                      }
                }
                // The footnote carries its own link to the flight page.
                descriptionHasOwnTrigger
              />
            );
          })}
          {south && (
            <StatCard
              valueSize="md"
              title={t("stats:records.names.southernmost")}
              value={formatRecordValue(
                { id: "northernmost", value: south.lat, unit: "degrees-north" },
                ctx
              )}
              description={pointDetail(south) ?? t("stats:records.noDetail")}
              evidence={pointEvidence(south)}
            />
          )}
        </div>
      )}
      <CountingHelp entries={help} testId="records-counting-help" />
    </section>
  );
}
