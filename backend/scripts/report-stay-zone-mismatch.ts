/**
 * READ-ONLY report: stays whose stored zone (`stay_zone`) is not the zone of their lodging's
 * coordinates (link 2026-11-28). It writes nothing; a data fix on prod is a separate step and
 * needs the owner's OK. Not run automatically.
 *
 * Usage
 * -----
 *   cd backend
 *   DATABASE_URL=… npx tsx scripts/report-stay-zone-mismatch.ts            # every account
 *   DATABASE_URL=… npx tsx scripts/report-stay-zone-mismatch.ts --user=<uuid>
 *
 * Output (stdout, tab-separated, for a terminal — it names hotels): stay id, user id, stored zone,
 * zone from coordinates, `same-offset` (only the name is off) or `OFFSET` (the instants are off
 * too), lodging name. A summary line closes it.
 */
import { prisma } from "../src/db";
import { stayZoneMismatch } from "../src/services/sharing/stayZoneAudit";

const PAGE = 1_000;

async function main(): Promise<void> {
  const userArg = process.argv.find((a) => a.startsWith("--user="));
  const userId = userArg ? userArg.slice("--user=".length) : undefined;
  let cursor: string | undefined;
  let checked = 0;
  let mismatched = 0;
  let offsetOff = 0;
  for (;;) {
    const rows = await prisma.lodgingStay.findMany({
      where: { stayZone: { not: null }, ...(userId ? { userId } : {}) },
      select: {
        id: true,
        userId: true,
        stayZone: true,
        checkInAt: true,
        checkOutAt: true,
        checkInDate: true,
        checkOutDate: true,
        lodging: { select: { name: true, lat: true, lon: true } },
      },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      checked += 1;
      const m = stayZoneMismatch(row);
      if (!m) continue;
      mismatched += 1;
      if (!m.sameOffset) offsetOff += 1;
      process.stdout.write(
        [
          m.id,
          m.userId,
          m.stored,
          m.fromCoordinates,
          m.sameOffset ? "same-offset" : "OFFSET",
          m.lodging,
        ].join("\t") + "\n"
      );
    }
    cursor = rows[rows.length - 1]?.id;
  }
  process.stdout.write(
    `checked ${checked} stays with a zone: ${mismatched} mismatched, ${offsetOff} with another offset\n`
  );
}

main()
  .catch((error: unknown) => {
    process.stderr.write(
      `report failed: ${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
