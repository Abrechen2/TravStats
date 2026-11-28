import fs from "fs";
import path from "path";
import { parse } from "csv-parse/sync";
import { prisma } from "./db";
import logger from "./utils/logger";

interface CSVShip {
  name: string;
  imo: string;
  cruise_line: string;
  year_built: string;
  gross_tonnage: string;
  capacity: string;
  status: string;
  /** "ocean" | "river" (#359); an absent column means ocean. */
  kind?: string;
}

const CSV_PATH = path.resolve(__dirname, "seedData", "ships.csv");

const toIntOrNull = (v: string): number | null => {
  if (!v || v.trim() === "") return null;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
};

/**
 * IMO numbers the seed once carried wrongly, checked against Wikidata on 2026-11-28 (the real link
 * between two servers matched "Mein Schiff 2" by a number no ship carries). Ordered so a number is
 * freed before another row takes it: the old Mein Schiff 6 row held the real Mein Schiff 5 number.
 */
export const SHIP_IMO_CORRECTIONS: readonly { name: string; wrong: string; right: string }[] = [
  { name: "Mein Schiff 6", wrong: "9753193", right: "9753208" },
  { name: "Mein Schiff 5", wrong: "9710139", right: "9753193" },
  { name: "Mein Schiff 2", wrong: "9834624", right: "9783576" },
  { name: "Mein Schiff 7", wrong: "9790153", right: "9851189" },
];

/**
 * Corrects catalogue rows seeded under a wrong IMO, idempotently. Only rows the seed made
 * (`isUserAdded = false`) under the expected name are touched; a right number some other row
 * already holds is left alone and logged, since merging two ships would move cruises.
 */
export async function correctSeededShipImos(): Promise<number> {
  let corrected = 0;
  for (const fix of SHIP_IMO_CORRECTIONS) {
    const row = await prisma.ship.findFirst({
      where: {
        imo: fix.wrong,
        isUserAdded: false,
        name: { equals: fix.name, mode: "insensitive" },
      },
      select: { id: true },
    });
    if (!row) continue;
    const taken = await prisma.ship.findUnique({ where: { imo: fix.right }, select: { id: true } });
    if (taken) {
      logger.warn({
        operation: "ship_imo_fix_skip",
        name: fix.name,
        imo: fix.right,
        reason: "taken",
      });
      continue;
    }
    await prisma.ship.update({ where: { id: row.id }, data: { imo: fix.right } });
    corrected += 1;
  }
  if (corrected > 0) logger.info({ operation: "ship_imo_fix_done", corrected });
  return corrected;
}

export async function seedShipsFromCSV(): Promise<number> {
  await correctSeededShipImos();
  if (!fs.existsSync(CSV_PATH)) {
    logger.warn({ operation: "seed_ships_skip", reason: "csv_missing", path: CSV_PATH });
    return 0;
  }

  const raw = fs.readFileSync(CSV_PATH, "utf-8");
  const rows = parse(raw, { columns: true, skip_empty_lines: true, trim: true }) as CSVShip[];

  let inserted = 0;
  for (const row of rows) {
    if (!row.name || !row.cruise_line) continue;

    const imo = row.imo?.trim() || null;
    if (imo) {
      const existing = await prisma.ship.findUnique({ where: { imo } });
      if (existing) continue;
    } else {
      // River ships rarely carry an IMO number (they are registered by ENI),
      // so a row without one is matched by name + line instead — otherwise
      // every boot would seed it again.
      const existing = await prisma.ship.findFirst({
        where: {
          imo: null,
          name: { equals: row.name.trim(), mode: "insensitive" },
          cruiseLine: { equals: row.cruise_line.trim(), mode: "insensitive" },
        },
        select: { id: true },
      });
      if (existing) continue;
    }
    const kind = row.kind?.trim() === "river" ? "river" : "ocean";

    await prisma.ship.create({
      data: {
        name: row.name.trim(),
        imo,
        cruiseLine: row.cruise_line.trim(),
        yearBuilt: toIntOrNull(row.year_built),
        grossTonnage: toIntOrNull(row.gross_tonnage),
        capacity: toIntOrNull(row.capacity),
        status: row.status?.trim() || "active",
        kind,
        isUserAdded: false,
      },
    });
    inserted += 1;
  }

  logger.info({ operation: "seed_ships_done", inserted });
  return inserted;
}
