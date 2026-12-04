/**
 * Pre-upgrade dump retention runs only after a dump was written: a failed new
 * dump must remove nothing (the older ones may be all there is to go back to).
 */
const createDatabaseDump = jest.fn();
jest.mock("../../services/backup/backupDatabase", () => ({
  createDatabaseDump: (outputPath: string) => createDatabaseDump(outputPath),
}));
jest.mock("../../prismaClient", () => {
  const client = {
    $queryRawUnsafe: async (q: string) =>
      q.includes("pre_upgrade_dump_keep") ? [{ keep: 1 }] : [{ count: 7n }],
    $disconnect: async () => undefined,
    $extends: () => client,
  };
  return { createPrismaClient: () => client };
});

import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const BACKUP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "travstats-retention-"));
process.env.BACKUP_PATH = BACKUP_DIR;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { maybeRunPreMigrationBackup } =
  require("../upgradeBackup") as typeof import("../upgradeBackup");

const seed = () => {
  const rows: Array<[string, string]> = [
    ["2.7.0-rc.1", "2026-10-01"],
    ["2.7.0-rc.2", "2026-10-02"],
    ["2.7.0", "2026-10-03"],
  ];
  for (const [v, d] of rows) {
    fs.writeFileSync(path.join(BACKUP_DIR, `pre-v${v}-upgrade-${d}T10-00-00-000.sql`), "x");
  }
};
const dumps = () => fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith("pre-v"));

beforeEach(() => {
  createDatabaseDump.mockReset();
  for (const f of dumps()) fs.rmSync(path.join(BACKUP_DIR, f));
  fs.writeFileSync(path.join(BACKUP_DIR, "last-version"), "0.0.1-previous");
  seed();
});
afterAll(() => fs.rmSync(BACKUP_DIR, { recursive: true, force: true }));

describe("pre-upgrade dump retention at boot", () => {
  it("a failed new dump removes nothing", async () => {
    createDatabaseDump.mockRejectedValue(new Error("Failed to start pg_dump"));
    await maybeRunPreMigrationBackup();
    expect(dumps()).toHaveLength(3);
  });

  it("a written dump prunes older rc dumps by the stored setting and keeps finals", async () => {
    createDatabaseDump.mockImplementation(async (out: string) => fs.writeFileSync(out, "new"));
    const ctx = await maybeRunPreMigrationBackup();
    expect(ctx.backupCreated).not.toBeNull();
    const left = dumps();
    expect(left.some((f) => f.startsWith("pre-v2.7.0-upgrade"))).toBe(true);
    // keep = 1: of the two rc dumps only the newest stays
    expect(left.some((f) => f.includes("2.7.0-rc.1"))).toBe(false);
    expect(left.some((f) => f.includes("2.7.0-rc.2"))).toBe(true);
  });
});
