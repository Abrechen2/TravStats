import { prisma } from "../../../db";
import { confirmZoneCompletion, zoneCompletionCard } from "../card";
import { createDryRun, type RunCounts } from "../dryRun";
import { createUser, d } from "./fixture";
import { readAll, waitForRun } from "./helpers";

/**
 * The stock measured on Prod 2026-12-11 (spec 2026-12-11-zone-audit-findings), in miniature:
 * 12 LEGACY_FAKE_UTC flights, 3 DATE_ONLY, 3 real flights without a zone, stays and visits
 * without one. The tagged flights are offered for review and, unpicked, stay byte-identical.
 */

describe("zone completion on a Prod-shaped account", () => {
  let userId: string;
  const fake: string[] = [];
  const dateOnly: string[] = [];

  beforeAll(async () => {
    userId = await createUser(`zc-prod-${Date.now()}`);
    const flight = (data: Record<string, unknown>) =>
      prisma.flight.create({
        data: { userId, depLat: 50.03, depLon: 8.57, arrLat: 41.8, arrLon: 12.25, ...data },
      });
    for (let i = 0; i < 12; i++) {
      const at = `2026-0${1 + (i % 9)}-1${i % 10}T1${i % 10}:15:00.000Z`;
      fake.push(
        (
          await flight({
            departureTime: d(at),
            arrivalTime: d(at),
            depTimeSemantics: "LEGACY_FAKE_UTC",
            arrTimeSemantics: "LEGACY_FAKE_UTC",
            depTimezone: "Europe/Berlin",
            arrTimezone: "Europe/Rome",
          })
        ).id
      );
    }
    for (let i = 0; i < 3; i++) {
      dateOnly.push(
        (
          await flight({
            departureTime: d(`2026-05-0${i + 1}T12:00:00.000Z`),
            arrivalTime: d(`2026-05-0${i + 1}T12:00:00.000Z`),
            depTimeSemantics: "DATE_ONLY",
            arrTimeSemantics: "DATE_ONLY",
            depTimezone: "Europe/Berlin",
            arrTimezone: "Europe/Rome",
          })
        ).id
      );
    }
    for (let i = 0; i < 3; i++) {
      await flight({
        departureTime: d(`2026-06-0${i + 1}T08:00:00.000Z`),
        arrivalTime: d(`2026-06-0${i + 1}T10:00:00.000Z`),
      });
    }
    const hotel = await prisma.lodging.create({
      data: { userId, name: "Hotel Muster", lat: 48.137, lon: 11.575 },
    });
    for (const day of ["2026-07-01", "2026-07-10"]) {
      await prisma.lodgingStay.create({
        data: {
          userId,
          lodgingId: hotel.id,
          checkIn: d(`${day}T00:00:00.000Z`),
          checkInTime: "16:00",
        },
      });
    }
    const place = await prisma.place.create({
      data: { userId, name: "Platz Muster", lat: 48.2, lon: 16.37 },
    });
    for (const hour of ["09", "13"]) {
      await prisma.placeVisit.create({
        data: {
          userId,
          placeId: place.id,
          visitedAt: d(`2026-08-01T${hour}:00:00.000Z`),
          visitedAtUtc: d(`2026-08-01T${String(Number(hour) - 2).padStart(2, "0")}:00:00.000Z`),
          writtenVia: "web",
        },
      });
    }
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
  });

  it("lists the tagged flights untouched and writes only the zoneless entries", async () => {
    const outcome = await createDryRun(userId);
    if (outcome.kind !== "created") throw new Error(outcome.kind);
    const run = await prisma.zoneCompletionRun.findUniqueOrThrow({ where: { id: outcome.runId } });
    const counts = run.counts as unknown as RunCounts;
    expect(counts.exceptions.legacy_fake_utc).toBe(12);
    expect(counts.exceptions.date_only).toBeUndefined();
    expect(counts.domains.flights).toEqual({ write: 18, report: 0, ask: 0 });
    expect(counts.domains.lodging_stays).toEqual({ write: 2, report: 0, ask: 0 });
    expect(counts.domains.place_visits).toEqual({ write: 2, report: 0, ask: 0 });

    const before = await readAll(userId);
    const card = await zoneCompletionCard(userId);
    expect(card?.sections.legacy_fake_utc.count).toBe(12);
    const keep = Object.fromEntries(card!.sections.legacy_fake_utc.rows.map((r) => [r.id, "keep"]));
    expect(await confirmZoneCompletion(userId, run.id, card!.confirmToken!, keep)).toBe("started");
    expect(await waitForRun(run.id, ["applied", "failed"])).toBe("applied");

    const after = await readAll(userId);
    const byId = (snap: Record<string, unknown>, id: string) =>
      (snap.flights as Array<{ id: string }>).find((f) => f.id === id);
    for (const id of [...fake, ...dateOnly]) expect(byId(after, id)).toEqual(byId(before, id));
    const final = await prisma.zoneCompletionRun.findUniqueOrThrow({ where: { id: run.id } });
    expect([final.applied, final.skipped]).toEqual([10, 0]);
    const zoneless = await prisma.flight.count({
      where: { userId, OR: [{ depTimezone: null }, { arrTimezone: null }] },
    });
    expect(zoneless).toBe(0);
  });
});
