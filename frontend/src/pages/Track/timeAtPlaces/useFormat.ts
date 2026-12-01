import { useTranslation } from "../../../hooks/useTranslation";
import { hoursText } from "../../../lib/api/timeAtPlaces";
import { appLocale } from "../../../lib/units";

export const NS = "track:timeAtPlaces";

/** The page's helpers: hours in the UI locale and a localised month name. */
export function useFormat() {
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

export const HOUR_MS = 3_600_000;
