import { prisma } from "../../../db";
import type { Prisma } from "../../../prisma";
import { markMonthsDirty, utcDaysOf } from "../dirtyDays";
import { takeTravTrackLock } from "../lock";
import { intervalsOf } from "../spanHoles";
import type { Span } from "../readSafe";

/**
 * The account's cleanup choices and road-matched stretches (rc46 extras C,
 * `travtrack_cleanups`). Raw points are never touched here or anywhere in
 * this folder: a row is a drawing aid over them, and deleting it is the undo.
 */

export type MatchRow = {
  id: string;
  fromMs: number;
  untilMs: number;
  /** One line per matched piece, `[lon, lat]`. */
  lines: [number, number][][];
  confidence: number;
  provider: string;
  pointCount: number;
};

export type SmoothingChoice = {
  /** The account-wide default (off unless switched on). */
  global: boolean;
  /** The choice for this span, or null when only the default applies. */
  span: boolean | null;
};

const asLines = (raw: unknown): [number, number][][] =>
  Array.isArray(raw)
    ? raw
        .filter(Array.isArray)
        .map((line) =>
          (line as unknown[]).filter(
            (c): c is [number, number] =>
              Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number"
          )
        )
    : [];

export async function smoothingChoice(userId: string, window: Span): Promise<SmoothingChoice> {
  const rows = await prisma.travTrackCleanup.findMany({
    where: { userId, kind: "smooth" },
    select: { fromMs: true, untilMs: true, enabled: true },
  });
  const global = rows.find((r) => r.fromMs === null)?.enabled ?? false;
  // A day with a repeated date's gap holds one choice row per interval (`setSmoothing`); an
  // interval with no row of its own inherits the account-wide choice.
  const perInterval = intervalsOf(window).map((i) =>
    rows.find(
      (r) =>
        r.fromMs !== null &&
        r.untilMs !== null &&
        Number(r.fromMs) <= i.fromMs &&
        Number(r.untilMs) >= i.untilMs
    )
  );
  const anyOwn = perInterval.some((r) => r !== undefined);
  return {
    global,
    span: anyOwn ? perInterval.every((r) => (r ? r.enabled : global)) : null,
  };
}

/**
 * Switch smoothing for the whole account (`span` null) or for one span of days. A span with
 * holes (a repeated date) is the union of its intervals: one row per interval, never the
 * envelope, which would smooth another date's track too.
 */
export async function setSmoothing(
  userId: string,
  span: Span | null,
  enabled: boolean
): Promise<void> {
  const wheres = (span ? intervalsOf(span) : [null]).map((i) => ({
    userId,
    kind: "smooth",
    fromMs: i ? BigInt(i.fromMs) : null,
    untilMs: i ? BigInt(i.untilMs) : null,
  }));
  await prisma.$transaction(async (tx) => {
    for (const where of wheres) {
      await tx.travTrackCleanup.deleteMany({ where });
      await tx.travTrackCleanup.create({ data: { ...where, enabled } });
    }
  });
}

/** The chosen "clean up" stretches (forgejo#451) that reach into the span. */
export async function collapseIntervals(
  userId: string,
  window: Span
): Promise<Array<{ fromMs: number; untilMs: number }>> {
  const rows = await prisma.travTrackCleanup.findMany({
    where: {
      userId,
      kind: "collapse",
      enabled: true,
      fromMs: { lt: BigInt(window.untilMs) },
      untilMs: { gt: BigInt(window.fromMs) },
    },
    select: { fromMs: true, untilMs: true },
  });
  return rows.map((r) => ({ fromMs: Number(r.fromMs), untilMs: Number(r.untilMs) }));
}

/**
 * Clean up one day, or undo it. The undo removes every choice that reaches into the day, not only
 * an exact match: the day's borders can have moved since (a re-cut), and the old row would stay on.
 * Switching on replaces only the exact row, so a neighbour's choice survives.
 * The month figures read the choice, so the days are owed to that projection again.
 */
export async function setCollapse(userId: string, span: Span, enabled: boolean): Promise<void> {
  const intervals = intervalsOf(span);
  await prisma.$transaction(async (tx) => {
    // The month projection reads under the same lock: it sees the choice or is still owed.
    await takeTravTrackLock(tx, userId);
    const removed: number[] = [];
    for (const i of intervals) {
      const row = {
        userId,
        kind: "collapse",
        fromMs: BigInt(i.fromMs),
        untilMs: BigInt(i.untilMs),
      };
      const reaching = {
        userId,
        kind: "collapse",
        fromMs: { lt: row.untilMs },
        untilMs: { gt: row.fromMs },
      };
      const where = enabled ? row : reaching;
      const old = await tx.travTrackCleanup.findMany({
        where,
        select: { fromMs: true, untilMs: true },
      });
      removed.push(...old.flatMap((r) => [Number(r.fromMs), Number(r.untilMs) - 1]));
      await tx.travTrackCleanup.deleteMany({ where });
      if (enabled) await tx.travTrackCleanup.create({ data: { ...row, enabled } });
    }
    await markMonthsDirty(
      tx,
      userId,
      utcDaysOf([...removed, ...intervals.flatMap((i) => [i.fromMs, i.untilMs - 1])])
    );
  });
}

export async function matchesIn(userId: string, window: Span): Promise<MatchRow[]> {
  const rows = await prisma.travTrackCleanup.findMany({
    where: {
      userId,
      kind: "mapMatch",
      fromMs: { lt: BigInt(window.untilMs) },
      untilMs: { gt: BigInt(window.fromMs) },
    },
    orderBy: { fromMs: "asc" },
  });
  return rows.map((r) => ({
    id: r.id,
    fromMs: Number(r.fromMs),
    untilMs: Number(r.untilMs),
    lines: asLines(r.geometry),
    confidence: r.confidence ?? 0,
    provider: r.provider ?? "",
    pointCount: r.pointCount ?? 0,
  }));
}

export async function storeMatch(userId: string, match: Omit<MatchRow, "id">): Promise<MatchRow> {
  // A stretch matched again replaces what was matched there before.
  const row = await prisma.$transaction(async (tx) => {
    await tx.travTrackCleanup.deleteMany({
      where: {
        userId,
        kind: "mapMatch",
        fromMs: BigInt(match.fromMs),
        untilMs: BigInt(match.untilMs),
      },
    });
    return tx.travTrackCleanup.create({
      data: {
        userId,
        kind: "mapMatch",
        fromMs: BigInt(match.fromMs),
        untilMs: BigInt(match.untilMs),
        geometry: match.lines as unknown as Prisma.InputJsonValue,
        confidence: match.confidence,
        provider: match.provider,
        pointCount: match.pointCount,
      },
    });
  });
  return { ...match, id: row.id };
}

/** The undo: false when there was nothing of this account's to remove. */
export async function deleteMatch(userId: string, id: string): Promise<boolean> {
  const { count } = await prisma.travTrackCleanup.deleteMany({
    where: { id, userId, kind: "mapMatch" },
  });
  return count > 0;
}
