import { prisma } from "../../../db";
import { loadPurposeEvidence, businessSourceOf } from "../purposeEvidence";
import type { CalendarEvent } from "../../calendar/icsParse";

/**
 * Business evidence from the calendar comes from the events themselves, not from a visit
 * finding's stored copy: the `dawarich_stays_shrink_calendar` trigger strips the rule and
 * the suggested purpose from every answered finding (privacy, 2026-11-23).
 */

let mockEvents: CalendarEvent[] = [];
jest.mock("../../calendar/sources", () => ({
  ...jest.requireActual("../../calendar/sources"),
  readSourceWindow: jest.fn(async () => ({ events: mockEvents })),
}));

const RANGE = { fromDay: "2026-11-10", toDay: "2026-11-12" };
const event = (uid: string, title: string, collection: string): CalendarEvent => ({
  uid,
  title,
  location: null,
  startMs: Date.UTC(2026, 10, 10, 8),
  endMs: Date.UTC(2026, 10, 10, 9),
  allDay: false,
  startDay: null,
  endDay: null,
  collection: { href: `https://c.example/${collection}/`, name: collection },
});

async function setup(status?: string) {
  const user = await prisma.user.create({
    data: { username: `tevid-${Date.now()}-${Math.random()}`, passwordHash: "x" },
  });
  const source = await prisma.calendarSource.create({
    data: { userId: user.id, label: "iCloud", kind: "caldav" },
  });
  await prisma.calendarRule.createMany({
    data: [
      {
        userId: user.id,
        position: 0,
        kind: "calendar",
        sourceId: source.id,
        collection: "Arbeit",
        purpose: "business",
      },
      {
        userId: user.id,
        position: 1,
        kind: "calendar",
        sourceId: source.id,
        collection: "Privat",
        purpose: "private",
      },
    ],
  });
  if (status) {
    // The finding the event matched, as the shrink trigger leaves it once answered.
    await prisma.dawarichStay.create({
      data: {
        userId: user.id,
        fingerprint: "fp",
        sourceStartAt: new Date("2026-11-10T08:00:00Z"),
        sourceEndAt: new Date("2026-11-10T09:00:00Z"),
        sourceLat: 48,
        sourceLon: 10,
        status,
        startAt: new Date("2026-11-10T08:00:00Z"),
        endAt: new Date("2026-11-10T09:00:00Z"),
        lat: 48,
        lon: 10,
        zone: "Europe/Berlin",
        pointCount: 3,
        evidence: { calendar: { rule: { id: "r", kind: "calendar", purpose: "business" } } },
      },
    });
  }
  return user;
}

afterEach(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: "tevid-" } } });
});

describe("purpose evidence from the calendar", () => {
  it.each(["accepted", "rejected"])(
    "a business-collection event backs a trip although its %s finding was shrunk of the rule",
    async (status) => {
      const user = await setup(status);
      mockEvents = [event("u1", "Kunde", "Arbeit")];
      const stay = await prisma.dawarichStay.findFirstOrThrow({ where: { userId: user.id } });
      // The trigger really did strip the rule: the finding alone is no evidence.
      expect(JSON.stringify(stay.evidence)).not.toContain("business");
      expect(businessSourceOf(stay.evidence)).toBeNull();
      const evidence = await loadPurposeEvidence(user.id, RANGE);
      expect(evidence).toHaveLength(1);
      expect(evidence[0]).toMatchObject({ source: "calendar", day: "2026-11-10" });
    }
  );

  it("a business-collection event backs a trip with no finding at all", async () => {
    const user = await setup();
    mockEvents = [event("u2", "Kunde", "Arbeit")];
    expect(await loadPurposeEvidence(user.id, RANGE)).toHaveLength(1);
  });

  it("a private-collection event gives no evidence", async () => {
    const user = await setup("accepted");
    mockEvents = [event("u3", "Zahnarzt", "Privat")];
    expect(await loadPurposeEvidence(user.id, RANGE)).toEqual([]);
  });

  it("no candidate range reads no calendar", async () => {
    const user = await setup();
    mockEvents = [event("u4", "Kunde", "Arbeit")];
    expect(await loadPurposeEvidence(user.id)).toEqual([]);
  });
});
