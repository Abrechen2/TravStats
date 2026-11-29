import { useState } from "react";
import { formatDayLabel } from "../../lib/format";
import { useTranslation } from "../../hooks/useTranslation";
import type { Passport } from "../../types/passport";
import { CountryLabel } from "../../lib/countryFlag";
import { InlineError, token } from "../ui";
import { logger } from "../../lib/logger";

export type ReviewVerdict = "ground" | "excluded";

/**
 * Track countries no record confirms — "Prüfen" (passport-weltbilanz). A
 * country any record, a ground contact or a verdict already confirms never
 * reaches this list (`shared/countryEvidenceTrack.ts`). One tap confirms the
 * ground contact or dismisses the country, through the existing overrides.
 */
export default function UnconfirmedCountries({
  countries,
  locale,
  onReview,
}: {
  countries: NonNullable<Passport["unconfirmedCountries"]>;
  locale: string;
  /** Saves the verdict and reloads; throws on failure. Absent: no buttons. */
  onReview?: (code: string, verdict: ReviewVerdict, firstDate: string) => Promise<void>;
}): JSX.Element | null {
  const { t } = useTranslation(["passport"]);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  if (countries.length === 0) return null;
  // Dawarich alone reads exactly as before TravTrack (plan E6); any TravTrack row names both.
  const onlyDawarich = countries.every((country) => country.source === "dawarich");
  const date = (day: string): string =>
    formatDayLabel(day, { day: "numeric", month: "short", year: "numeric" }, locale);
  const review = async (code: string, verdict: ReviewVerdict, firstDate: string) => {
    if (!onReview) return;
    setBusy(code);
    setFailed(null);
    try {
      await onReview(code, verdict, firstDate);
    } catch (err) {
      logger.warn("Passport review could not be saved", err);
      setFailed(code);
    } finally {
      setBusy(null);
    }
  };
  const button = (code: string, verdict: ReviewVerdict, firstDate: string) => (
    <button
      type="button"
      disabled={busy !== null}
      onClick={(): void => void review(code, verdict, firstDate)}
      className="min-h-[44px] px-3 rounded-lg border text-sm font-semibold disabled:opacity-50"
      style={{
        borderColor: verdict === "ground" ? token("accent") : token("border-button"),
        color: verdict === "ground" ? token("accent") : token("text"),
      }}
    >
      {t(verdict === "ground" ? "passport:unconfirmed.confirm" : "passport:unconfirmed.dismiss")}
    </button>
  );
  return (
    <section
      aria-labelledby="unconfirmed-countries-heading"
      className="rounded-2xl border p-4 sm:p-5"
      style={{ background: token("surface"), borderColor: token("border"), color: token("text") }}
    >
      <h2 id="unconfirmed-countries-heading" className="text-base font-semibold mb-1">
        {t("passport:unconfirmed.title")}
      </h2>
      <p className="text-sm mb-4" style={{ color: token("muted") }}>
        {t(
          onlyDawarich
            ? "passport:unconfirmed.explanation"
            : "passport:unconfirmed.explanationLocation"
        )}
      </p>
      {onReview && (
        <p className="text-xs mb-4" style={{ color: token("muted") }} data-testid="confirm-hint">
          {t("passport:unconfirmed.confirmHint")}
        </p>
      )}
      <ul className="space-y-3">
        {countries.map((country) => (
          <li
            key={`${country.code}-${country.source}`}
            className="text-sm flex flex-wrap items-center gap-3"
          >
            <div className="min-w-0 flex-1">
              <span className="font-medium">
                <CountryLabel country={country.code} />
              </span>
              <p className="text-xs" style={{ color: token("muted") }}>
                {t(
                  country.source === "travtrack"
                    ? "passport:unconfirmed.observationTravTrack"
                    : "passport:unconfirmed.observation",
                  { days: country.observedDays, points: country.pointCount }
                )}
                {" · "}
                <time dateTime={country.firstDate}>{date(country.firstDate)}</time>
                {country.lastDate !== country.firstDate && (
                  <>
                    {" – "}
                    <time dateTime={country.lastDate}>{date(country.lastDate)}</time>
                  </>
                )}
              </p>
              {failed === country.code && (
                <InlineError>{t("passport:unconfirmed.actionError")}</InlineError>
              )}
            </div>
            {onReview && (
              <div className="flex gap-2">
                {button(country.code, "ground", country.firstDate)}
                {button(country.code, "excluded", country.firstDate)}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
