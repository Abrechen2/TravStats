/** Execution reads parser codes first, then the manual place fields. */
export function flightCodes(booking: {
  details?: Record<string, unknown>;
  originPlace?: unknown;
  place?: unknown;
}) {
  const from = String(booking.details?.depIata ?? booking.originPlace ?? "");
  const to = String(booking.details?.arrIata ?? booking.place ?? "");
  return { from, to, complete: /^[a-z]{3}$/i.test(from.trim()) && /^[a-z]{3}$/i.test(to.trim()) };
}
