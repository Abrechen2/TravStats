import type { JSX } from "react";
import { useTranslation } from "../../../hooks/useTranslation";
import Button from "../../ui/Button";
import InlineError from "../../ui/InlineError";
import type { CalendarGeocodeStatus } from "../../../lib/api/calendarSources";

const NS = "suggestionSources:calendar.geocode";
const PROVIDER_NAMES: Readonly<Record<string, string>> = { nominatim: "Nominatim" };

/** The geocoder engine as a person reads it ("Nominatim"), the raw id for anything unknown. */
export const providerName = (provider: string): string => PROVIDER_NAMES[provider] ?? provider;

/**
 * Under the switch: whether lookups really run. A switch that is on but unconfirmed (never, or
 * the geocoder moved to another host) or blocked by the server says so, with the way out.
 */
export default function GeocodeStatusLine({
  status,
  disabled,
  onConfirm,
}: {
  status: CalendarGeocodeStatus | null;
  disabled: boolean;
  onConfirm: () => void;
}): JSX.Element | null {
  const { t } = useTranslation(["suggestionSources"]);
  if (status === "needsConfirmation")
    return (
      <div className="flex flex-wrap items-center" style={{ gap: 8 }}>
        <InlineError testId="cal-geocode-status" tone="warning">
          {t(`${NS}.needsConfirmation`)}
        </InlineError>
        <Button disabled={disabled} onClick={onConfirm} data-testid="cal-geocode-confirm">
          {t(`${NS}.confirm`)}
        </Button>
      </div>
    );
  if (status === "blocked")
    return (
      <InlineError testId="cal-geocode-status" tone="warning">
        {t(`${NS}.blocked`)}
      </InlineError>
    );
  return null;
}
