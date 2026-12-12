import { prisma } from "../../../db";
import { d } from "./fixture";

/**
 * The 12 `LEGACY_FAKE_UTC` flights measured on Prod 2026-12-11, in invented form: some still hold
 * the airport's wall clock, some were already converted by the 3b script and kept the tag, one
 * lacks its departure zone, one departs inside Berlin's spring-forward gap. No real booking.
 */

const FRA = { depLat: 50.03, depLon: 8.57 };
const JFK = { arrLat: 40.64, arrLon: -73.78 };
const FCO = { arrLat: 41.8, arrLon: 12.25 };

export interface LegacyFixture {
  /** Stored value is the wall clock (wall reading plausible, UTC reading not). */
  wall: string[];
  /** Stored value is already the real instant (the tag was kept). */
  converted: string[];
  /** Departure zone missing: the wall reading fills it from the coordinates. */
  zoneless: string;
  /** Departure at 02:30 on the night Berlin springs forward: no wall reading. */
  gap: string;
  /** Carries an original document. */
  withDocument: string;
  documentId: string;
}

export async function createLegacyFlights(userId: string): Promise<LegacyFixture> {
  const flight = (data: Record<string, unknown>) =>
    prisma.flight
      .create({
        data: {
          userId,
          depTimeSemantics: "LEGACY_FAKE_UTC",
          arrTimeSemantics: "LEGACY_FAKE_UTC",
          depTimezone: "Europe/Berlin",
          ...FRA,
          arrLat: 0,
          arrLon: 0,
          ...data,
        },
      })
      .then((f) => f.id);
  const wall: string[] = [];
  for (let i = 0; i < 6; i++) {
    // 10:00 in Frankfurt, 12:45 in New York: 8 h 45 min in the air, as the wall clocks say.
    wall.push(
      await flight({
        ...JFK,
        arrTimezone: "America/New_York",
        departureTime: d(`2026-0${i + 4}-1${i}T10:00:00.000Z`),
        arrivalTime: d(`2026-0${i + 4}-1${i}T12:45:00.000Z`),
      })
    );
  }
  const converted: string[] = [];
  for (let i = 0; i < 3; i++) {
    // Already the real instants of a 10:00 → 12:00 Frankfurt–Rome flight in summer.
    converted.push(
      await flight({
        ...FCO,
        arrTimezone: "Europe/Rome",
        departureTime: d(`2026-07-2${i}T08:00:00.000Z`),
        arrivalTime: d(`2026-07-2${i}T10:00:00.000Z`),
      })
    );
  }
  const zoneless = await flight({
    ...FCO,
    depTimezone: null,
    arrTimezone: "Europe/Rome",
    departureTime: d("2026-08-03T09:00:00.000Z"),
    arrivalTime: d("2026-08-03T11:00:00.000Z"),
  });
  const gap = await flight({
    ...FCO,
    arrTimezone: "Europe/Rome",
    departureTime: d("2027-03-28T02:30:00.000Z"),
    arrivalTime: d("2027-03-28T05:00:00.000Z"),
  });
  const withDocument = await flight({
    ...FCO,
    arrTimezone: "Europe/Rome",
    departureTime: d("2026-09-01T07:00:00.000Z"),
    arrivalTime: d("2026-09-01T09:05:00.000Z"),
  });
  const doc = await prisma.document.create({
    data: {
      userId,
      storedName: `zc-legacy-${Date.now()}`,
      originalName: "Buchung-Muster.pdf",
      mimetype: "application/pdf",
      sizeBytes: 1,
      sha256: "zc-legacy",
      format: "pdf",
    },
  });
  await prisma.documentLink.create({
    data: { documentId: doc.id, flightId: withDocument, role: "primary", provenance: "user" },
  });
  return { wall, converted, zoneless, gap, withDocument, documentId: doc.id };
}
