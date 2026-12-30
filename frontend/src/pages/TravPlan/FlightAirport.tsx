import { useEffect, useState } from "react";
import { EntityPicker } from "../../components/ui/EntityPicker";
import { airportsApi } from "../../lib/api/airports";
import type { Airport } from "../../lib/api/types";
import { logger } from "../../lib/logger";
import { useTranslation } from "../../hooks/useTranslation";

export function FlightAirport({
  departure,
  query,
  onChange,
}: {
  departure: boolean;
  query: string;
  onChange: (text: string, airport?: Airport) => void;
}) {
  const { t } = useTranslation("travplan");
  const [focused, setFocused] = useState(false);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ term: string; airports: Airport[] | null }>();
  const term = focused ? query.trim() : "";
  useEffect(() => {
    if (term.length < 2) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const airports = await airportsApi.search(term);
        if (current) setResult({ term, airports });
      } catch (error) {
        if (!current) return;
        logger.warn("TravPlan airport search failed", error);
        setResult({ term, airports: null });
      }
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [term, attempt]);
  const matches = result?.term === term ? result.airports : undefined;
  return (
    <div
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      <EntityPicker
        label={t(departure ? "airport.from" : "airport.to")}
        query={query}
        inputProps={{ maxLength: 200 }}
        onFocus={() => setFocused(true)}
        open={term.length >= 2}
        popover
        onQueryChange={(text) => {
          setFocused(true);
          onChange(text);
        }}
        status={matches === undefined ? "loading" : matches === null ? "failed" : "ready"}
        onRetry={() => {
          setResult(undefined);
          retry(attempt + 1);
        }}
        options={(matches ?? []).flatMap((a) =>
          a.iata
            ? [
                {
                  id: String(a.id ?? a.iata),
                  label: a.iata + " — " + a.name,
                  detail: a.city,
                  airport: a,
                },
              ]
            : []
        )}
        onPick={({ airport }) => {
          onChange(airport.iata!, airport);
          setFocused(false);
        }}
      />
    </div>
  );
}
