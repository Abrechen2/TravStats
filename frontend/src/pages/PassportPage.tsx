import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import AppShell from "../components/ui/AppShell";
import { Tabs, Toggletip, token } from "../components/ui";
import YearPicker, { type YearValue } from "../components/ui/YearPicker";
import { Segmented } from "../components/ui/Segmented";

import UnconfirmedCountries, {
  type ReviewVerdict,
} from "../components/Passport/UnconfirmedCountries";
import ExcludedCountries from "../components/Passport/ExcludedCountries";
import CountryOverrideDialog, {
  type CountryOverrideTarget,
} from "../components/Passport/CountryOverrideDialog";
import CountryTable from "../components/Passport/CountryTable";
import EvidenceSummary from "../components/Passport/EvidenceSummary";
import PassportKpis from "../components/Passport/PassportKpis";
import PassportWorldMap from "../components/Passport/PassportWorldMap";
import PassportContinentBars from "../components/Passport/PassportContinentBars";
import { PassportMilestones, PassportNext } from "../components/Passport/PassportMilestones";
import PassportYearsChart from "../components/Passport/PassportYearsChart";
import PassportCountryCards from "../components/Passport/PassportCountryCards";
import CountryDetailDialog from "../components/Passport/CountryDetailDialog";
import {
  continentBars,
  countryViews,
  pickerYears,
  type CountryView,
} from "../components/Passport/passportView";
import { statsApi } from "../lib/api";
import { passportOverridesApi } from "../lib/api/passportOverrides";
import { classifyLoadFailure, type LoadFailure } from "../lib/api/loadFailure";
import { useTranslation } from "../hooks/useTranslation";
import { useDismissedNotice } from "../hooks/useDismissedNotice";
import { useAuthStore } from "../store/authStore";
import { useEnabledDomains } from "../hooks/useEnabledDomains";
import { logger } from "../lib/logger";
import type { Passport, PassportCountry } from "../types/passport";

/**
 * The passport, redesigned as "Weltbilanz" (owner decision 2026-11-29): what
 * the page tells — countries, continents, airports, days abroad, the map by
 * evidence, milestones — instead of a passport look. The stamps are gone from
 * the page; the payload keeps them, because the airport count is theirs.
 *
 * Every number comes from GET /stats/passport (optionally `?year=`) and
 * nothing is recomputed here; `components/Passport/passportView.ts` only sorts,
 * filters and maps the server's answer onto colours.
 *
 * ONE NUMBER IS NOT THE WHOLE ANSWER. The page is empty only when the TOTAL is
 * empty: a passport whose every country was reached on a connection still
 * lists them, because those are the rows a reader needs to correct.
 *
 * The owner asked for flags on the country cards and for "von 195"; the
 * denominator is named on the KPI rather than hidden in a percentage.
 */

type Tab = "overview" | "countries";
type CountriesView = "cards" | "table";

function Panel({
  title,
  info,
  children,
}: {
  title: string;
  info?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <section
      className="rounded-2xl border p-4 sm:p-5 h-full"
      style={{ background: token("surface"), borderColor: token("border") }}
      aria-label={title}
    >
      <h2 className="flex items-center gap-1 text-base font-semibold mb-3">
        {title}
        {info && <Toggletip content={info} subject={title} />}
      </h2>
      {children}
    </section>
  );
}

const buttonStyle = { borderColor: token("border-button"), color: token("text") };

export default function PassportPage(): JSX.Element {
  const { t, i18n } = useTranslation(["passport", "common"]);
  // One dismissal per user, keyed to the change it explains.
  const userId = useAuthStore((s) => s.user?.id ?? "anonymous");
  const countingNotice = useDismissedNotice(`passport-counting-2026-09.${userId}`);
  const { isEnabled } = useEnabledDomains();
  const [year, setYear] = useState<YearValue>("all");
  const [years, setYears] = useState<number[]>([]);
  const [passport, setPassport] = useState<Passport | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [listView, setListView] = useState<CountriesView>("cards");
  const [detail, setDetail] = useState<CountryView | null>(null);
  // The correction dialog (forgejo#308): closed, adding (null target) or correcting.
  const [dialog, setDialog] = useState<{ target: CountryOverrideTarget | null } | null>(null);
  const selectedYear = year === "all" ? null : year;

  /**
   * Reload after an override write. It THROWS on failure rather than setting
   * the page's own failure state: the write did happen, so the page keeps
   * what it shows and the dialog says the reload failed.
   */
  const reloadPassport = useCallback(async (): Promise<void> => {
    setPassport(await statsApi.getPassport(selectedYear ?? undefined));
  }, [selectedYear]);
  const correct = useCallback(
    (row: PassportCountry) =>
      setDialog({ target: { code: row.code, override: row.override ?? null } }),
    []
  );
  /** "Prüfen": one tap confirms the ground contact or dismisses the country (forgejo#308 overrides). */
  const review = useCallback(
    async (code: string, verdict: ReviewVerdict, firstDate: string): Promise<void> => {
      await passportOverridesApi.save(code, {
        verdict,
        note: t(
          verdict === "ground"
            ? "passport:unconfirmed.confirmNote"
            : "passport:unconfirmed.dismissNote"
        ),
        // The first observed day is a day the track recorded, never an invented one.
        day: verdict === "ground" ? firstDate : null,
      });
      await reloadPassport();
    },
    [reloadPassport, t]
  );

  // The flights domain is the one precondition: the passport is built from
  // flights, so a reader with flights off gets the explanation below.
  useEffect(() => {
    if (!isEnabled("flight")) return;
    let live = true;
    setLoading(true);
    setFailure(null);
    statsApi
      .getPassport(selectedYear ?? undefined)
      .then((answer) => {
        if (!live) return;
        setPassport(answer);
        // The picker's years come from the lifetime answer, so a year view never shrinks them.
        if (selectedYear === null) setYears(pickerYears(answer, new Date().getUTCFullYear()));
      })
      .catch((err) => {
        if (!live) return;
        setFailure(classifyLoadFailure(err));
        logger.error("Failed to load passport:", err);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [isEnabled, selectedYear]);

  /** Does any country carry track evidence? — spec §3.4c; an existence check, never a derivation. */
  const hasTracks = useMemo(
    () => (passport?.countries ?? []).some((c) => c.kinds.includes("track")),
    [passport]
  );
  const views = useMemo(() => (passport ? countryViews(passport) : []), [passport]);
  const locale = i18n.language === "de" ? "de-DE" : "en-GB";

  if (!isEnabled("flight")) {
    return (
      <AppShell>
        <h1 className="t-screen-title mb-2">{t("passport:title")}</h1>
        <p className="text-sm" style={{ color: token("muted") }}>
          {t("passport:needsFlights")}
        </p>
      </AppShell>
    );
  }

  const empty = passport !== null && passport.summary.countriesTotal === 0;

  return (
    <AppShell>
      <div className="print:max-w-none print:py-0 flex flex-col gap-5">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 id="passport-heading" className="t-screen-title">
              {t("passport:title")}
            </h1>
            <p className="text-sm" style={{ color: token("muted") }}>
              {selectedYear === null
                ? t("passport:view.subtitle")
                : t("passport:view.subtitleYear", { year: selectedYear })}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            {years.length > 0 && (
              <YearPicker
                years={years.map((y) => ({ year: y }))}
                value={year}
                onChange={setYear}
                label={t("passport:view.yearLabel")}
              />
            )}
            {passport && (
              <button
                type="button"
                onClick={(): void => setDialog({ target: null })}
                className="min-h-[44px] text-sm px-3 rounded-lg border"
                style={buttonStyle}
              >
                {t("passport:overrides.add")}
              </button>
            )}
            {passport && passport.summary.countriesTotal > 0 && (
              <button
                type="button"
                onClick={(): void => window.print()}
                className="min-h-[44px] text-sm px-3 rounded-lg border"
                style={buttonStyle}
              >
                {t("passport:print")}
              </button>
            )}
          </div>
        </header>

        {loading && (
          <p className="text-sm" style={{ color: token("muted") }}>
            {t("common:loading.default")}
          </p>
        )}

        {/* A failed load says so; it never falls through to a card of zeros. */}
        {!loading && failure !== null && (
          <div className="rounded-xl p-6" style={{ background: token("surface") }}>
            <p className="text-sm mb-3">{t("passport:loadError")}</p>
            <button
              type="button"
              onClick={(): void => window.location.reload()}
              className="min-h-[44px] text-sm px-3 rounded-lg border"
              style={buttonStyle}
            >
              {t("common:buttons.retry")}
            </button>
          </div>
        )}

        {!loading && failure === null && passport !== null && (
          <>
            {/* Design §5: a number that changes without explanation reads as data loss. */}
            {passport.summary.legacyCountries !== passport.summary.countries &&
              !countingNotice.dismissed && (
                <p
                  className="rounded-md px-3 py-2 text-xs"
                  style={{ background: token("surface"), border: `1px solid ${token("border")}` }}
                >
                  <span>
                    {t("passport:countingChanged.text", {
                      before: passport.summary.legacyCountries,
                      after: passport.summary.countries,
                    })}
                  </span>
                  <span className="ml-2">
                    <a href="#passport-evidence" className="underline">
                      {t("passport:countingChanged.what")}
                    </a>
                  </span>
                  <button
                    type="button"
                    onClick={countingNotice.dismiss}
                    className="ml-3 underline"
                    style={{ color: token("muted") }}
                  >
                    {t("passport:countingChanged.dismiss")}
                  </button>
                </p>
              )}

            {empty ? (
              <div className="rounded-xl p-8 text-center" style={{ background: token("surface") }}>
                <p className="text-sm" style={{ color: token("muted") }}>
                  {t("passport:empty")}
                </p>
              </div>
            ) : (
              <>
                <PassportKpis passport={passport} year={selectedYear} locale={locale} />
                {(passport.summary.unclearCountries ?? 0) > 0 && (
                  // forgejo#299: a chain the records cannot decide is named, never folded away.
                  <p
                    className="text-xs"
                    style={{ color: token("muted") }}
                    data-testid="passport-unclear-count"
                  >
                    {t("passport:summary.unclearCountries")}: {passport.summary.unclearCountries}
                  </p>
                )}
                <div className="print:hidden">
                  <Tabs
                    value={tab}
                    onChange={setTab}
                    label={t("passport:view.tabsLabel")}
                    idPrefix="passport"
                    tabs={[
                      { value: "overview", label: t("passport:view.tabs.overview") },
                      {
                        value: "countries",
                        label: t("passport:view.tabs.countries"),
                        count: views.length,
                      },
                    ]}
                  />
                </div>
              </>
            )}

            {!empty && tab === "overview" && (
              <div className="flex flex-col gap-5" data-testid="passport-overview">
                <div className="grid gap-5 lg:grid-cols-3">
                  <div className="lg:col-span-2">
                    <Panel title={t("passport:map.title")} info={t("passport:map.info")}>
                      <PassportWorldMap views={views} locale={locale} onOpen={setDetail} />
                    </Panel>
                  </div>
                  <Panel
                    title={t("passport:continents.title")}
                    info={t("passport:continents.denominator")}
                  >
                    <PassportContinentBars bars={continentBars(passport)} />
                  </Panel>
                </div>
                <div className="grid gap-5 lg:grid-cols-2">
                  <Panel
                    title={t("passport:milestones.title")}
                    info={t("passport:milestones.info")}
                  >
                    <PassportMilestones
                      milestones={passport.insights?.milestones ?? []}
                      locale={locale}
                    />
                  </Panel>
                  <div className="flex flex-col gap-5">
                    <Panel title={t("passport:years.title")} info={t("passport:years.info")}>
                      <PassportYearsChart
                        years={passport.insights?.countriesByYear ?? []}
                        selected={selectedYear}
                      />
                    </Panel>
                    <Panel title={t("passport:next.title")}>
                      <PassportNext next={passport.insights?.next ?? []} />
                    </Panel>
                  </div>
                </div>
              </div>
            )}

            <UnconfirmedCountries
              countries={passport.unconfirmedCountries ?? []}
              locale={locale}
              onReview={review}
            />

            {!empty && tab === "countries" && (
              <div className="flex flex-col gap-4" data-testid="passport-countries">
                <div className="print:hidden">
                  <Segmented
                    value={listView}
                    onChange={setListView}
                    label={t("passport:cards.viewLabel")}
                    options={[
                      { value: "cards", label: t("passport:cards.viewCards") },
                      { value: "table", label: t("passport:cards.viewTable") },
                    ]}
                  />
                </div>
                {listView === "cards" ? (
                  <PassportCountryCards
                    views={views}
                    groups={passport.groups}
                    locale={locale}
                    onOpen={setDetail}
                  />
                ) : (
                  <CountryTable countries={passport.countries} onCorrect={correct} />
                )}
              </div>
            )}

            <ExcludedCountries
              countries={passport.excludedCountries ?? []}
              onChanged={reloadPassport}
            />

            {!empty && (
              <details
                id="passport-evidence"
                className="rounded-2xl border p-4 sm:p-5"
                style={{ background: token("surface"), borderColor: token("border") }}
              >
                <summary className="cursor-pointer min-h-[44px] flex items-center text-sm font-semibold">
                  {t("passport:view.howCounted")}
                </summary>
                <div className="mt-3">
                  <EvidenceSummary summary={passport.summary} hasTracks={hasTracks} />
                </div>
              </details>
            )}
          </>
        )}
      </div>
      <CountryDetailDialog
        view={detail}
        locale={locale}
        onClose={(): void => setDetail(null)}
        onCorrect={correct}
      />
      <CountryOverrideDialog
        open={dialog !== null}
        target={dialog?.target ?? null}
        locale={locale}
        onClose={(): void => setDialog(null)}
        onChanged={reloadPassport}
      />
    </AppShell>
  );
}
