/**
 * The two reads the passport's insights and its ground classifier need beyond
 * the evidence loaders (passport-weltbilanz): the account's trips, and the
 * TravTrack fixes of the track days no record confirms yet.
 *
 * The fix read is bounded on both axes — the newest `MAX_GROUND_DAYS` candidate
 * days and at most `MAX_GROUND_FIXES` fixes — so a request never scans a whole
 * history. A day past either bound is simply not classified: its country stays
 * on the review list, which is the honest default, never a confirmation.
 */
import { prisma } from "../../db";
import { getCountryResolver } from "../geo/countryFromCoordinates";
import { groundContacts, type GroundContact } from "../../shared/countryEvidenceTrack";
import type { CountryDayRow } from "./trackEvidence";
import type { PassportTrip } from "./passportInsights";

export const MAX_GROUND_DAYS = 60;
export const MAX_GROUND_FIXES = 150_000;
const DAY_MS = 86_400_000;

const dayOf = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);

/** Every trip with its local days (the dual-written day columns first). */
export async function loadPassportTrips(userId: string): Promise<PassportTrip[]> {
  const rows = await prisma.trip.findMany({
    where: { userId },
    select: { id: true, name: true, status: true, startDay: true, endDay: true, startDate: true, endDate: true }, // prettier-ignore
  });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    startDay: dayOf(r.startDay ?? r.startDate),
    endDay: dayOf(r.endDay ?? r.endDate),
    status: r.status,
  }));
}

/** Consecutive UTC days merged into `[from, until)` ranges. */
export function dayRanges(days: readonly string[]): Array<{ from: Date; until: Date }> {
  const out: Array<{ from: Date; until: Date }> = [];
  for (const day of [...days].sort()) {
    const from = new Date(`${day}T00:00:00Z`);
    const until = new Date(from.getTime() + DAY_MS);
    const last = out[out.length - 1];
    if (last && last.until.getTime() === from.getTime()) last.until = until;
    else out.push({ from, until });
  }
  return out;
}

/**
 * Ground contacts in the countries of the TravTrack days no record confirms.
 * Only a contact in one of those countries is returned: a dwell elsewhere on
 * the same day proves a country that is already confirmed or was never asked.
 */
export async function loadGroundContacts(
  userId: string,
  rows: readonly CountryDayRow[],
  confirmed: ReadonlySet<string>
): Promise<GroundContact[]> {
  const candidates = rows.filter(
    (r) => r.source === "travtrack" && !confirmed.has(r.countryCode.toUpperCase())
  );
  if (candidates.length === 0) return [];
  const wanted = new Set(candidates.map((r) => r.countryCode.toUpperCase()));
  const days = [...new Set(candidates.map((r) => r.date))]
    .sort()
    .reverse()
    .slice(0, MAX_GROUND_DAYS);
  const resolver = await getCountryResolver();
  const contacts: GroundContact[] = [];
  let budget = MAX_GROUND_FIXES;
  for (const range of dayRanges(days).reverse()) {
    if (budget <= 0) break;
    const fixes = await prisma.travTrackPoint.findMany({
      where: { userId, t: { gte: range.from, lt: range.until } },
      select: { t: true, lat: true, lon: true, accuracyM: true, altitudeM: true, speedMps: true },
      orderBy: [{ t: "asc" }, { seq: "asc" }],
      take: budget,
    });
    budget -= fixes.length;
    const found = groundContacts(
      fixes.map((f) => ({ atMs: f.t.getTime(), lat: f.lat, lon: f.lon, accuracyM: f.accuracyM, altitudeM: f.altitudeM, speedMps: f.speedMps })), // prettier-ignore
      (lat, lon) => resolver.countryAt(lat, lon)
    );
    contacts.push(...found.filter((c) => wanted.has(c.code)));
  }
  return contacts;
}
