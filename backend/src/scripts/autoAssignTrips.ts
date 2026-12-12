/**
 * One-time auto-assign of the trip-less stock (rule: services/tripSuggestions/autoAssignPlan.ts).
 *
 *   tsx src/scripts/autoAssignTrips.ts dry <userId|all>           report only, writes nothing
 *   tsx src/scripts/autoAssignTrips.ts apply <userId> --confirmed  links, writes an undo log
 *   tsx src/scripts/autoAssignTrips.ts undo <userId> <runId>       takes a run back
 *
 * `apply` refuses without `--confirmed`; run `dry` first and show the report to the owner.
 */
import { prisma } from "../db";
import {
  applyAutoAssignStock,
  dryRunAutoAssign,
  undoAutoAssign,
} from "../services/tripSuggestions/autoAssign";

async function userIds(arg: string): Promise<string[]> {
  if (arg !== "all") return [arg];
  const rows = await prisma.trip.findMany({ distinct: ["userId"], select: { userId: true } });
  return rows.map((r) => r.userId);
}

async function main(): Promise<void> {
  const [command, who, extra] = process.argv.slice(2);
  if (!who)
    throw new Error("usage: autoAssignTrips <dry|apply|undo> <userId|all> [--confirmed|runId]");
  if (command === "dry") {
    for (const userId of await userIds(who)) {
      console.log(JSON.stringify({ userId, ...(await dryRunAutoAssign(userId)) }, null, 2));
    }
  } else if (command === "apply") {
    if (who === "all") throw new Error("apply runs for one account at a time");
    const result = await applyAutoAssignStock(who, { confirmed: extra === "--confirmed" });
    console.log(JSON.stringify(result, null, 2));
  } else if (command === "undo") {
    if (!extra) throw new Error("undo needs a run id");
    console.log(JSON.stringify(await undoAutoAssign(who, extra), null, 2));
  } else {
    throw new Error(`unknown command ${command}`);
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
