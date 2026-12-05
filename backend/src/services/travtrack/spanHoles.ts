export type Span = {
  fromMs: number;
  untilMs: number;
  /**
   * Instants inside `[fromMs, untilMs)` that are not part of the span: the stretch another date
   * occupies between two windows of a repeated date (ADR 0004 §5). The span is a union of
   * intervals; the envelope alone would take that other date's points.
   */
  holes?: ReadonlyArray<{ fromMs: number; untilMs: number }>;
};

/** `t` of a point inside the span: the envelope less its holes (a Prisma `where` part). */
export const pointsInSpan = (span: Span) => ({
  t: { gte: new Date(span.fromMs), lt: new Date(span.untilMs) },
  ...(span.holes && span.holes.length > 0
    ? {
        NOT: span.holes.map((h) => ({ t: { gte: new Date(h.fromMs), lt: new Date(h.untilMs) } })),
      }
    : {}),
});

/** The intervals a span is the union of, ascending: the envelope cut at its holes. */
export function intervalsOf(span: Span): Array<{ fromMs: number; untilMs: number }> {
  const out: Array<{ fromMs: number; untilMs: number }> = [];
  let at = span.fromMs;
  for (const h of [...(span.holes ?? [])].sort((a, b) => a.fromMs - b.fromMs)) {
    if (h.fromMs > at) out.push({ fromMs: at, untilMs: Math.min(h.fromMs, span.untilMs) });
    at = Math.max(at, h.untilMs);
  }
  if (span.untilMs > at) out.push({ fromMs: at, untilMs: span.untilMs });
  return out;
}
