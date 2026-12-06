import { serializeTime, type LocalDateValue, type TimeValue } from "../../../shared/time/wire";

/**
 * D3 `times` on the day-source reads (spec 2026-12-06-app-follows-server, S1c): the epoch-ms
 * spans stay (the map draws by them), and every instant also goes out as a `TimeValue` on the
 * profile zone the day is cut in, the day itself as a `LocalDateValue`. The app formats these and
 * never turns `fromMs` into a clock reading.
 */
const dayValue = (date: string, zone: string): LocalDateValue => ({
  date,
  zone,
  precision: "day",
});

const span = (fromMs: number, untilMs: number, zone: string) => ({
  from: serializeTime(new Date(fromMs), zone) as TimeValue,
  until: serializeTime(new Date(untilMs), zone) as TimeValue,
});

export interface SpanLike {
  fromMs: number;
  untilMs: number;
}

/** `+02:00` for a signed offset in seconds, the form a client shows as it is. */
export function offsetDisplay(offsetS: number): string {
  const sign = offsetS < 0 ? "-" : "+";
  const minutes = Math.round(Math.abs(offsetS) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${sign}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export function withDaySourceTimes<
  T extends {
    segments: SpanLike[];
    bridges: SpanLike[];
    breaks: Array<[number, number]>;
    clockOffset: { offsetS: number } | null;
  },
>(summary: T, date: string, zone: string) {
  return {
    ...summary,
    clockOffset: summary.clockOffset
      ? { ...summary.clockOffset, offsetDisplay: offsetDisplay(summary.clockOffset.offsetS) }
      : null,
    segments: summary.segments.map((s) => ({ ...s, times: span(s.fromMs, s.untilMs, zone) })),
    bridges: summary.bridges.map((b) => ({ ...b, times: span(b.fromMs, b.untilMs, zone) })),
    breakTimes: summary.breaks.map(([f, u]) => span(f, u, zone)),
    times: { day: dayValue(date, zone) },
  };
}

export function withQuestionableTimes<D extends { date: string }>(
  page: { total: number; days: D[] },
  zone: string,
  pageIndex: number,
  pageSize: number
) {
  return {
    ...page,
    pageSize,
    // The next page's index, or null on the last: the client does not do the paging arithmetic.
    nextPage: (pageIndex + 1) * pageSize < page.total ? pageIndex + 1 : null,
    days: page.days.map((d) => ({ ...d, times: { day: dayValue(d.date, zone) } })),
  };
}
