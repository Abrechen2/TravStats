import { useTranslation } from "../../../hooks/useTranslation";
import { useDisplayFormat } from "../../../lib/format";
import type { TripCalendarDay, TripSuggestion } from "../../../types/tripSuggestion";
import { memberAccent } from "../TripMemberMark";

const NS = "dataQuality:inbox.tripSuggestions.strip";

/**
 * The calendar strip of a calendar-backed trip card (owner 2026-12-05): one column per day, from
 * the day before the trip to the day after, with the business events of the account's calendars
 * and the entries accepting would attach — the card read at a glance instead of "7 Kalendertermine".
 * The days come from the server (`calendarDays`); a card without them draws nothing.
 */
export default function TripCalendarStrip({
  suggestion,
}: {
  suggestion: Pick<TripSuggestion, "startDay" | "endDay" | "calendarDays">;
}) {
  const { t } = useTranslation(["dataQuality"]);
  const format = useDisplayFormat();
  const days = suggestion.calendarDays;
  if (!days || days.length === 0) return null;
  const inside = (d: TripCalendarDay) => d.day >= suggestion.startDay && d.day <= suggestion.endDay;
  return (
    <section aria-label={t(`${NS}.title`)} className="space-y-1" data-testid="trip-calendar-strip">
      <h4 className="t-label-mono">{t(`${NS}.title`)}</h4>
      <ol className="flex gap-2 overflow-x-auto pb-1">
        {days.map((d) => (
          <li
            key={d.day}
            data-testid="trip-calendar-day"
            className="min-w-36 max-w-48 flex-1 shrink-0 rounded-md border border-(--ts-border) p-2 text-xs"
            style={{ opacity: inside(d) ? 1 : 0.6 }}
          >
            <p className="t-label-mono">{format.localDate(d.day, { weekday: true })}</p>
            <ul className="mt-1 space-y-1">
              {d.events.map((e, i) => (
                <li key={`e${i}`} className="break-words">
                  <span className="text-(--ts-muted)">
                    {e.allDay
                      ? t(`${NS}.allDay`)
                      : `${format.localClock(e.from ?? "")}–${format.localClock(e.until ?? "")}`}
                  </span>{" "}
                  {e.title}
                </li>
              ))}
              {d.more > 0 && (
                <li className="text-(--ts-muted)">{t(`${NS}.more`, { count: d.more })}</li>
              )}
              {d.visits.map((v) => (
                <li
                  key={v.key}
                  className="break-words"
                  style={{ borderLeft: `3px solid ${memberAccent(v.domain)}`, paddingLeft: 4 }}
                >
                  {v.label}
                  <span className="sr-only"> · {t(`${NS}.attaches`)}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  );
}
