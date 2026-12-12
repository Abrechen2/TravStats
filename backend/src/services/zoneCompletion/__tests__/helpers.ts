import { prisma } from "../../../db";

/** Every entry of one account the zone completion may touch, as stored (for byte comparisons). */
export async function readAll(userId: string): Promise<Record<string, unknown>> {
  const [flights, stays, visits, cruises, cruiseStops, tripStops] = await Promise.all([
    prisma.flight.findMany({ where: { userId }, orderBy: { id: "asc" } }),
    prisma.lodgingStay.findMany({ where: { userId }, orderBy: { id: "asc" } }),
    prisma.placeVisit.findMany({ where: { userId }, orderBy: { id: "asc" } }),
    prisma.cruise.findMany({ where: { userId }, orderBy: { id: "asc" } }),
    prisma.cruiseStop.findMany({ where: { cruise: { userId } }, orderBy: { id: "asc" } }),
    prisma.tripStop.findMany({ where: { trip: { userId } }, orderBy: { id: "asc" } }),
  ]);
  return JSON.parse(
    JSON.stringify({ flights, stays, visits, cruises, cruiseStops, tripStops }, (_k, v: unknown) =>
      typeof v === "bigint" ? v.toString() : v
    )
  ) as Record<string, unknown>;
}

/** Waits until the run reaches one of `statuses` (the apply and undo run in the heavy slot). */
export async function waitForRun(runId: string, statuses: string[], ms = 20_000): Promise<string> {
  const until = Date.now() + ms;
  for (;;) {
    const run = await prisma.zoneCompletionRun.findUniqueOrThrow({ where: { id: runId } });
    if (statuses.includes(run.status)) return run.status;
    if (Date.now() > until) throw new Error(`run ${runId} stuck in ${run.status}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export async function rowsOf(runId: string) {
  return prisma.zoneCompletionRow.findMany({ where: { runId } });
}

/** The row of one entry (and end) in a run, or undefined. */
export function pick(
  rows: Awaited<ReturnType<typeof rowsOf>>,
  rowId: string,
  part = "row"
): Awaited<ReturnType<typeof rowsOf>>[number] | undefined {
  return rows.find((r) => r.rowId === rowId && r.part === part);
}
