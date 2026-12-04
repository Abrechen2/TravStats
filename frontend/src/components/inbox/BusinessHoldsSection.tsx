import { useCallback, useEffect, useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../hooks/useTranslation";
import { sharingApi } from "../../lib/api/sharing";
import { logger } from "../../lib/logger";
import { dateLocaleForLanguage } from "../../lib/units";
import { formatTimeValue } from "../../shared/time/wire";
import { reportPageError } from "../../store/pageErrorStore";
import { useToastStore } from "../../store/toastStore";
import type { BusinessHoldTrip, BusinessMode } from "../../types/sharingBusiness";
import { sharingErrorKey } from "../sharing/sharingCopy";
import { Button, Card, InlineError, Pill, Select } from "../ui";

const NS = "sharing:inbox.business";
const MODES: BusinessMode[] = ["ask", "share", "never"];

/**
 * Business visits held back from a linked trip (owner, 2026-12-04): one card per trip that grows
 * as visits are held — its heading carries counts only — with Teilen / Privat lassen per visit
 * and the trip's "Geschäftliche Besuche" choice. Only the author ever sees this. A failure stays
 * on the card.
 */
export default function BusinessHoldsSection({
  onCount,
}: {
  onCount?: (count: number) => void;
}): JSX.Element | null {
  const { t, i18n } = useTranslation(["sharing"]);
  const locale = dateLocaleForLanguage(i18n.language);
  const addToast = useToastStore((s) => s.addToast);
  const [trips, setTrips] = useState<BusinessHoldTrip[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const list = await sharingApi.listBusinessHolds();
      setTrips(list);
      setLoadError(null);
      onCount?.(list.filter((trip) => trip.count > 0).length);
    } catch (error) {
      logger.error("Failed to load held business visits:", error);
      setLoadError(t(`${NS}.loadFailed`));
    }
  }, [onCount, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (tripId: string, action: () => Promise<string>) => {
    setBusy(tripId);
    setErrors(({ [tripId]: _gone, ...rest }) => rest);
    try {
      addToast("success", await action());
      await load();
    } catch (error) {
      logger.error("Failed to answer held business visits:", error);
      const message = t(sharingErrorKey(error, `${NS}.decideFailed`));
      setErrors((prev) => ({ ...prev, [tripId]: message }));
      reportPageError(message);
    } finally {
      setBusy(null);
    }
  };

  const decide = (tripId: string, ids: string[], how: "release" | "keep-private") =>
    run(tripId, async () => {
      const count = await sharingApi.decideBusinessHolds(ids, how);
      return t(`${NS}.${how === "release" ? "released" : "kept"}`, { count });
    });

  const setMode = (tripId: string, mode: BusinessMode) =>
    run(tripId, async () => {
      await sharingApi.setBusinessMode(tripId, mode);
      return t(`${NS}.modeSaved`);
    });

  if (loadError)
    return (
      <InlineError testId="share-business-load-error">
        {loadError}{" "}
        <button type="button" className="underline" onClick={() => void load()}>
          {t("sharing:inbox.errors.retry")}
        </button>
      </InlineError>
    );
  if (!trips || trips.length === 0) return null;

  return (
    <section aria-label={t(`${NS}.title`)} className="space-y-3" data-testid="share-business">
      <h2 className="t-label-mono">{t(`${NS}.title`)}</h2>
      {/* A trip with a set choice and nothing waiting keeps a line, so the choice stays changeable. */}
      {trips.map((trip) => {
        const off = busy === trip.tripId;
        return (
          <Card key={trip.tripId} data-testid="share-business-trip">
            <p className="mb-3 text-sm">
              {trip.count > 0
                ? t(`${NS}.head`, { count: trip.count, trip: trip.tripName })
                : trip.tripName}{" "}
              <Link to={`/trips/${trip.tripId}`} className="text-sm">
                {t("sharing:inbox.notices.open")}
              </Link>
            </p>
            <ul className="mb-3 flex flex-col gap-2">
              {trip.entries.map((e) => (
                <li
                  key={e.id}
                  className="flex flex-wrap items-center gap-2 text-sm"
                  data-testid="share-business-entry"
                >
                  <span className="min-w-0 flex-1">
                    <span style={{ color: "var(--ts-text-bright)" }}>{e.placeName}</span>
                    {e.times.visitedAt && (
                      <span className="t-caption">
                        {" · "}
                        {formatTimeValue(e.times.visitedAt, locale)}
                      </span>
                    )}{" "}
                    {e.kind === "update" && (
                      <Pill color="var(--ts-warn)">{t(`${NS}.changed`)}</Pill>
                    )}
                  </span>
                  <Button
                    variant="primary"
                    disabled={off}
                    onClick={() => void decide(trip.tripId, [e.id], "release")}
                  >
                    {t(`${NS}.release`)}
                  </Button>
                  <Button
                    disabled={off}
                    onClick={() => void decide(trip.tripId, [e.id], "keep-private")}
                  >
                    {t(`${NS}.keepPrivate`)}
                  </Button>
                </li>
              ))}
            </ul>
            <label className="flex flex-wrap items-center gap-2 text-sm">
              {t(`${NS}.modeLabel`)}
              <Select
                value={trip.mode}
                disabled={off}
                onChange={(ev) => void setMode(trip.tripId, ev.target.value as BusinessMode)}
                data-testid="share-business-mode"
              >
                {MODES.map((m) => (
                  <option key={m} value={m}>
                    {t(`${NS}.mode.${m}`)}
                  </option>
                ))}
              </Select>
            </label>
            {errors[trip.tripId] && (
              <InlineError className="mt-2">{errors[trip.tripId]}</InlineError>
            )}
          </Card>
        );
      })}
    </section>
  );
}
