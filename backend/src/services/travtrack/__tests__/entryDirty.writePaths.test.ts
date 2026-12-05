import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";

/**
 * Every Prisma write to a flight, a lodging stay, a cruise stop or a trip marks the travel days dirty
 * through the `$allOperations` hook (`services/travtrack/entryDirty.ts`). A raw SQL write
 * bypasses that hook, so none may exist unless it names its reason with
 * `// dirty-days-exempt: <reason>` within the three lines above it. Fails on a new raw write.
 */

const SRC = join(__dirname, "../../..");
const RAW_WRITE =
  /(insert\s+into|update|delete\s+from)\s+"?(flights|lodging_stays|cruise_stops|cruises|trips)"?\b/i;
const MARK = /\/\/ dirty-days-exempt: \S/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return ["generated", "__tests__", "scripts"].includes(name) ? [] : sources(path);
    }
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("entry writes — no raw SQL write dodges the dirty-day hook", () => {
  it("finds no unmarked raw write to the evidence tables", () => {
    const offenders: string[] = [];
    for (const path of sources(SRC)) {
      const lines = readFileSync(path, "utf8").split("\n");
      lines.forEach((line, i) => {
        const raw = /\$(executeRaw|queryRaw)(Unsafe)?/.test(
          lines.slice(Math.max(0, i - 4), i + 1).join("\n")
        );
        if (!raw || !RAW_WRITE.test(line)) return;
        const marked = lines.slice(Math.max(0, i - 3), i).some((l) => MARK.test(l));
        if (!marked) offenders.push(`${relative(SRC, path)}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("the detector sees a raw write", () => {
    const sample = ["await tx.$executeRaw`", "  UPDATE flights SET status = 'x'`"].join("\n");
    const lines = sample.split("\n");
    expect(RAW_WRITE.test(lines[1])).toBe(true);
  });
});
