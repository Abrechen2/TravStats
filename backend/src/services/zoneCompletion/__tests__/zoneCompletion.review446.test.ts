import { prisma } from "../../../db";
import { confirmZoneCompletion, undoZoneCompletion, zoneCompletionCard } from "../card";
import { createDryRun } from "../dryRun";
import { LEGACY_PART, legacyFlightCandidate } from "../domains/legacyFlights";
import type { Row } from "../domains/flightShared";
import { createUser, d } from "./fixture";
import { pick, readAll, rowsOf, waitForRun } from "./helpers";

/**
 * forgejo#446 (Codex review of integrate/rc10, 2026-12-14): the account that holds only legacy
 * flights, "leave as is" surviving a retry, the 500-row card limit, a failed run that must stay
 * reachable, and the repeated hour. Invented flights only.
 */

const CHOICE_LIMIT = 500;
const flight = (userId: string, i: number) => ({
  userId,
  depTimeSemantics: "LEGACY_FAKE_UTC" as const,
  arrTimeSemantics: "LEGACY_FAKE_UTC" as const,
  depTimezone: "Europe/Berlin",
  arrTimezone: "America/New_York",
  depLat: 50.03,
  depLon: 8.57,
  arrLat: 40.64,
  arrLon: -73.78,
  // 10:00 in Frankfurt, 12:45 in New York: only the wall reading fits the distance.
  departureTime: d(new Date(Date.UTC(2020, 0, 1 + i, 10, 0)).toISOString()),
  arrivalTime: d(new Date(Date.UTC(2020, 0, 1 + i, 12, 45)).toISOString()),
});
const legacyOf = async (userId: string) =>
  prisma.flight.count({ where: { userId, depTimeSemantics: "LEGACY_FAKE_UTC" } });

describe("forgejo#446: the zone card's gaps", () => {
  const users: string[] = [];
  const newUser = async (tag: string): Promise<string> => {
    const id = await createUser(`zc-446-${tag}-${Date.now()}`);
    users.push(id);
    return id;
  };
  afterAll(async () => {
    for (const id of users) await prisma.user.delete({ where: { id } });
  });

  it("1: an account holding only a decidable legacy flight gets a card from the recurring check", async () => {
    const userId = await newUser("only-legacy");
    const f = await prisma.flight.create({ data: flight(userId, 0) });
    const before = await readAll(userId);
    const outcome = await createDryRun(userId, { stragglersOnly: true });
    expect(outcome.kind).toBe("created");
    // The card is a preview: the recurring check never writes the flight.
    expect(await readAll(userId)).toEqual(before);
    expect((await zoneCompletionCard(userId))?.run.status).toBe("dry_run");
    expect(await prisma.flight.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
      depTimeSemantics: "LEGACY_FAKE_UTC",
    });
  });

  it("2: 'leave as is' survives a retry and silences the recurring check for that flight", async () => {
    const userId = await newUser("keep");
    const kept = await prisma.flight.create({ data: flight(userId, 0) });
    const taken = await prisma.flight.create({ data: flight(userId, 1) });
    const run = (await createDryRun(userId)) as { runId: string };
    const card = await zoneCompletionCard(userId);
    const keptRow = pick(await rowsOf(run.runId), kept.id, LEGACY_PART)!;
    expect(
      await confirmZoneCompletion(userId, run.runId, card!.confirmToken!, { [keptRow.id]: "keep" })
    ).toBe("started");
    await waitForRun(run.runId, ["applied"]);
    expect(await legacyOf(userId)).toBe(1);

    // A failure after the first write: the card comes back as `failed` with the account's
    // choices gone from the page. The retry carries none — the kept flight must stay as it is.
    await prisma.zoneCompletionRun.update({ where: { id: run.runId }, data: { status: "failed" } });
    const retryCard = await zoneCompletionCard(userId);
    expect(retryCard?.run.status).toBe("failed");
    expect(await confirmZoneCompletion(userId, run.runId, retryCard!.confirmToken!, {})).toBe(
      "started"
    );
    await waitForRun(run.runId, ["applied"]);
    expect(await prisma.flight.findUniqueOrThrow({ where: { id: kept.id } })).toMatchObject({
      depTimeSemantics: "LEGACY_FAKE_UTC",
    });
    expect(await prisma.flight.findUniqueOrThrow({ where: { id: taken.id } })).not.toMatchObject({
      depTimeSemantics: "LEGACY_FAKE_UTC",
    });
    expect((await rowsOf(run.runId)).find((r) => r.id === keptRow.id)?.status).toBe("kept");

    // And the recurring check does not open a new card about a flight the account left alone.
    expect(await createDryRun(userId, { stragglersOnly: true })).toEqual({ kind: "nothingNew" });
  });

  it("keeps earlier exclusions when another flight triggers a new card", async () => {
    const userId = await newUser("another");
    const kept = await prisma.flight.create({ data: flight(userId, 0) });
    await prisma.flight.create({ data: flight(userId, 1) });
    const first = (await createDryRun(userId)) as { runId: string };
    const row = pick(await rowsOf(first.runId), kept.id, LEGACY_PART)!;
    const token = (await zoneCompletionCard(userId))!.confirmToken!;
    expect(await confirmZoneCompletion(userId, first.runId, token, { [row.id]: "keep" })).toBe(
      "started"
    );
    await waitForRun(first.runId, ["applied"]);

    const fresh = await prisma.flight.create({ data: flight(userId, 2) });
    for (const stragglersOnly of [true, false]) {
      const next = await createDryRun(userId, { stragglersOnly });
      if (next.kind !== "created") throw new Error(next.kind);
      const rows = await rowsOf(next.runId);
      expect(pick(rows, fresh.id, LEGACY_PART)?.status).toBe("proposed");
      expect(pick(rows, kept.id, LEGACY_PART)?.status).toBe("kept");
      if (!stragglersOnly) {
        const card = (await zoneCompletionCard(userId))!;
        expect(await confirmZoneCompletion(userId, next.runId, card.confirmToken!, {})).toBe(
          "started"
        );
        await waitForRun(next.runId, ["applied"]);
        expect(await legacyOf(userId)).toBe(1);
        expect(pick(await rowsOf(next.runId), kept.id, LEGACY_PART)?.status).toBe("kept");
      }
    }
    await prisma.flight.update({
      where: { id: kept.id },
      data: { departureTime: d("2020-01-01T10:15:00Z") },
    });
    const changed = (await createDryRun(userId)) as { runId: string };
    expect(pick(await rowsOf(changed.runId), kept.id, LEGACY_PART)?.status).toBe("proposed");
  });

  it("records an all-keep confirmation without touching any flight", async () => {
    const userId = await newUser("keep-all");
    await prisma.flight.createMany({ data: [flight(userId, 0), flight(userId, 1)] });
    const before = await readAll(userId);
    const { runId } = (await createDryRun(userId)) as { runId: string };
    const token = (await zoneCompletionCard(userId))!.confirmToken!;
    const choices = Object.fromEntries((await rowsOf(runId)).map((r) => [r.id, "keep"]));
    expect(await confirmZoneCompletion(userId, runId, token, choices)).toBe("started");
    await waitForRun(runId, ["applied"]);
    expect((await rowsOf(runId)).map((r) => r.status)).toEqual(["kept", "kept"]);
    expect(await readAll(userId)).toEqual(before);
    expect(await createDryRun(userId, { stragglersOnly: true })).toEqual({ kind: "nothingNew" });
    const next = (await createDryRun(userId)) as { runId: string };
    const [reconsidered] = await rowsOf(next.runId);
    const card = (await zoneCompletionCard(userId))!;
    expect(
      await confirmZoneCompletion(userId, next.runId, card.confirmToken!, {
        [reconsidered.id]: "reading:utc",
      })
    ).toBe("started");
    await waitForRun(next.runId, ["applied"]);
    expect(await legacyOf(userId)).toBe(1);
  });

  it("3: entries beyond the card's 500 rows are changed only on an explicit bulk confirmation", async () => {
    const userId = await newUser("many");
    await prisma.flight.createMany({
      data: Array.from({ length: CHOICE_LIMIT + 1 }, (_, i) => flight(userId, i)),
    });
    const run = (await createDryRun(userId)) as { runId: string };
    const card = await zoneCompletionCard(userId);
    const section = card!.sections.legacy_fake_utc;
    expect(section.count).toBe(CHOICE_LIMIT + 1);
    expect(section.rows).toHaveLength(CHOICE_LIMIT);
    expect(card!.unseenChoices).toBe(1);

    expect(await confirmZoneCompletion(userId, run.runId, card!.confirmToken!, {})).toBe("started");
    await waitForRun(run.runId, ["applied"]);
    // The one row the card never showed was not touched.
    expect(await legacyOf(userId)).toBe(1);

    // The bulk confirmation names them: a fresh card, the rest taken with `includeUnseen`.
    const again = (await createDryRun(userId)) as { runId: string };
    const card2 = await zoneCompletionCard(userId);
    expect(card2!.unseenChoices).toBe(0);
    expect(await confirmZoneCompletion(userId, again.runId, card2!.confirmToken!, {})).toBe(
      "started"
    );
    await waitForRun(again.runId, ["applied"]);
    expect(await legacyOf(userId)).toBe(0);
  }, 120_000);

  it("3b: includeUnseen takes the rows the card did not show", async () => {
    const userId = await newUser("many-bulk");
    await prisma.flight.createMany({
      data: Array.from({ length: CHOICE_LIMIT + 1 }, (_, i) => flight(userId, i)),
    });
    const run = (await createDryRun(userId)) as { runId: string };
    const card = await zoneCompletionCard(userId);
    expect(
      await confirmZoneCompletion(
        userId,
        run.runId,
        card!.confirmToken!,
        {},
        { includeUnseen: true }
      )
    ).toBe("started");
    await waitForRun(run.runId, ["applied"]);
    expect(await legacyOf(userId)).toBe(0);
  }, 120_000);

  it("6: a failed run stays the card — a new dry run does not hide it", async () => {
    const userId = await newUser("failed");
    await prisma.flight.create({ data: flight(userId, 0) });
    const run = (await createDryRun(userId)) as { runId: string };
    await prisma.zoneCompletionRun.update({ where: { id: run.runId }, data: { status: "failed" } });
    expect(await createDryRun(userId)).toEqual({ kind: "unfinished", runId: run.runId });
    expect(await createDryRun(userId, { stragglersOnly: true })).toEqual({
      kind: "unfinished",
      runId: run.runId,
    });
    expect((await zoneCompletionCard(userId))?.run.id).toBe(run.runId);
    await prisma.zoneCompletionRun.update({
      where: { id: run.runId },
      data: { status: "undo_failed" },
    });
    expect((await createDryRun(userId)).kind).toBe("unfinished");
  });

  it("5: a repeated hour is said on the row and never counted as proven", () => {
    // Europe/Berlin, 2026-10-25: 02:30 happens twice (00:30Z and 01:30Z).
    const row = {
      id: "f-fold",
      userId: "u",
      flightNumber: "XX1",
      dataSource: "email_import",
      createdAt: d("2026-04-12T08:00:00Z"),
      timeUnconfirmed: false,
      depIata: "FRA",
      arrIata: "JFK",
      depName: "Frankfurt",
      arrName: "New York",
      depTimeSemantics: "LEGACY_FAKE_UTC",
      arrTimeSemantics: "LEGACY_FAKE_UTC",
      depTimezone: "Europe/Berlin",
      arrTimezone: "America/New_York",
      depLat: 50.03,
      depLon: 8.57,
      arrLat: 40.64,
      arrLon: -73.78,
      departureTime: d("2026-10-25T02:30:00Z"),
      arrivalTime: d("2026-10-25T05:15:00Z"),
    } as unknown as Row;
    // Even a sibling of the same number cannot say which of the two 02:30 it was.
    const c = legacyFlightCandidate(row, new Map(), [], [{ day: "2026-09-01", depUtc: "02:30" }]);
    expect(c?.evidence).toMatchObject({ wallAmbiguous: true, unconfirmedByDefault: true });
  });

  it("7: an undo after a half-way failure restores what was written and spares an entry edited since", async () => {
    const userId = await newUser("undo-failed");
    const a = await prisma.flight.create({ data: flight(userId, 0) });
    const b = await prisma.flight.create({ data: flight(userId, 1) });
    const run = (await createDryRun(userId)) as { runId: string };
    const card = await zoneCompletionCard(userId);
    expect(await confirmZoneCompletion(userId, run.runId, card!.confirmToken!, {})).toBe("started");
    await waitForRun(run.runId, ["applied"]);
    await prisma.zoneCompletionRun.update({ where: { id: run.runId }, data: { status: "failed" } });
    // The account edits flight b's time after the write: the undo must not take it back.
    const editedAt = d("2020-01-02T08:00:00.000Z");
    await prisma.flight.update({ where: { id: b.id }, data: { departureTime: editedAt } });

    expect(await undoZoneCompletion(userId, run.runId)).toBe("started");
    await waitForRun(run.runId, ["undone"]);
    expect((await prisma.flight.findUniqueOrThrow({ where: { id: a.id } })).depTimeSemantics).toBe(
      "LEGACY_FAKE_UTC"
    );
    const edited = await prisma.flight.findUniqueOrThrow({ where: { id: b.id } });
    expect(edited.departureTime).toEqual(editedAt);
    expect(edited.depTimeSemantics).not.toBe("LEGACY_FAKE_UTC");
    expect(
      (await rowsOf(run.runId)).filter((r) => r.status === "undo_skipped_edited")
    ).toHaveLength(1);
  });

  it.each([
    // Asia/Kathmandu is +05:45 all year: the wall clock 10:00 is 04:15Z.
    ["Asia/Kathmandu", "2026-04-10T10:00:00Z", false, false],
    // Australia/Lord_Howe falls back by 30 minutes: 01:45 on 2026-04-05 happens twice.
    ["Australia/Lord_Howe", "2026-04-05T01:45:00Z", true, false],
    // ... and springs forward 02:00 → 02:30 on 2026-10-04: 02:15 is on no clock.
    ["Australia/Lord_Howe", "2026-10-04T02:15:00Z", false, true],
  ])("odd zones: %s at %s (repeated=%s, skipped=%s)", (zone, stored, repeated, skipped) => {
    const row = {
      id: "f-odd",
      userId: "u",
      flightNumber: "XX2",
      dataSource: "email_import",
      createdAt: d("2026-04-12T08:00:00Z"),
      timeUnconfirmed: false,
      depIata: "KTM",
      arrIata: "DEL",
      depName: "Kathmandu",
      arrName: "Delhi",
      depTimeSemantics: "LEGACY_FAKE_UTC",
      arrTimeSemantics: "LEGACY_FAKE_UTC",
      depTimezone: zone,
      arrTimezone: "Asia/Kolkata",
      depLat: 27.7,
      depLon: 85.35,
      arrLat: 28.55,
      arrLon: 77.1,
      departureTime: d(stored),
      arrivalTime: null,
    } as unknown as Row;
    const c = legacyFlightCandidate(row, new Map());
    const ev = c?.evidence as Record<string, unknown>;
    expect(ev.wallAmbiguous).toBe(repeated);
    expect(ev.wallGap).toBe(skipped);
    // A clock in a skipped half hour has no wall reading to offer; the others do.
    expect(c?.options?.some((o) => o.reading === "wall")).toBe(!skipped);
  });
});
