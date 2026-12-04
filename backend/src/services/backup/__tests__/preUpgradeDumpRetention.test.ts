import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  prunePreUpgradeDumps,
  readPreUpgradeDumpKeep,
  DEFAULT_PRE_UPGRADE_DUMP_KEEP,
} from "../preUpgradeDumpRetention";

let dir: string;
const dump = (version: string, ts: string, bytes = 10) => {
  const name = `pre-v${version}-upgrade-${ts}.sql`;
  fs.writeFileSync(path.join(dir, name), "x".repeat(bytes));
  return name;
};
const left = () => fs.readdirSync(dir).sort();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "predump-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("pre-upgrade dump retention", () => {
  it("removes rc and beta dumps beyond the newest 2 and reports bytes", () => {
    const a = dump("2.8.0-rc.1", "2026-11-01T10-00-00-000");
    const b = dump("2.8.0-rc.2", "2026-11-02T10-00-00-000");
    const c = dump("2.8.0-beta.3", "2026-11-03T10-00-00-000");
    const d = dump("2.8.0-rc.4", "2026-11-04T10-00-00-000");
    const r = prunePreUpgradeDumps({ dir, keep: 2, runningVersion: "2.8.0-rc.4" });
    expect(r).toEqual({ removed: 2, freedBytes: 20 });
    expect(left()).toEqual([c, d].sort());
    expect(left()).not.toContain(a);
    expect(left()).not.toContain(b);
  });

  it("keeps every dump of a final version and files that are not dumps", () => {
    const f1 = dump("2.6.0", "2026-01-01T10-00-00-000");
    const f2 = dump("2.7.0", "2026-02-01T10-00-00-000");
    fs.writeFileSync(path.join(dir, "notes.txt"), "keep");
    dump("2.8.0-rc.1", "2026-11-01T10-00-00-000");
    dump("2.8.0-rc.2", "2026-11-02T10-00-00-000");
    dump("2.8.0-rc.3", "2026-11-03T10-00-00-000");
    prunePreUpgradeDumps({ dir, keep: 2, runningVersion: "2.8.0-rc.3" });
    expect(left()).toEqual(expect.arrayContaining([f1, f2, "notes.txt"]));
    expect(left()).toHaveLength(5);
  });

  it("keeps the only dump of the running version even outside the newest 2", () => {
    const mine = dump("2.8.0-rc.1", "2026-11-01T10-00-00-000");
    dump("2.8.0-rc.2", "2026-11-02T10-00-00-000");
    dump("2.8.0-rc.3", "2026-11-03T10-00-00-000");
    const r = prunePreUpgradeDumps({ dir, keep: 2, runningVersion: "2.8.0-rc.1" });
    expect(r.removed).toBe(0);
    expect(left()).toContain(mine);
  });

  it("keeps the ORIGINAL dump of the running version across boot retries, not the latest", () => {
    const original = dump("2.8.0-rc.5", "2026-11-05T10-00-00-000");
    dump("2.8.0-rc.5", "2026-11-05T11-00-00-000");
    dump("2.8.0-rc.5", "2026-11-05T12-00-00-000");
    dump("2.8.0-rc.5", "2026-11-05T13-00-00-000");
    prunePreUpgradeDumps({ dir, keep: 2, runningVersion: "2.8.0-rc.5" });
    expect(left()).toContain(original);
    expect(left()).toHaveLength(3);
  });

  it("setting 0 keeps all", () => {
    for (let i = 1; i <= 5; i++) dump(`2.8.0-rc.${i}`, `2026-11-0${i}T10-00-00-000`);
    expect(prunePreUpgradeDumps({ dir, keep: 0, runningVersion: "2.8.0-rc.5" }).removed).toBe(0);
    expect(left()).toHaveLength(5);
  });

  it("a missing directory removes nothing and does not throw", () => {
    expect(
      prunePreUpgradeDumps({ dir: path.join(dir, "nope"), keep: 2, runningVersion: "x" })
    ).toEqual({
      removed: 0,
      freedBytes: 0,
    });
  });

  it("falls back to the default when the column is not there yet (boot before migrate)", async () => {
    const client = {
      $queryRawUnsafe: async () =>
        Promise.reject(new Error('column "pre_upgrade_dump_keep" does not exist')),
    };
    expect(await readPreUpgradeDumpKeep(client as never)).toBe(DEFAULT_PRE_UPGRADE_DUMP_KEEP);
    // a connection failure is NOT "no column": skip pruning (0) instead of deleting
    const down = { $queryRawUnsafe: async () => Promise.reject(new Error("connection refused")) };
    expect(await readPreUpgradeDumpKeep(down as never)).toBe(0);
    const set = { $queryRawUnsafe: async () => [{ keep: 0 }] };
    expect(await readPreUpgradeDumpKeep(set as never)).toBe(0);
  });
});
