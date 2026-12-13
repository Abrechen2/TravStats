import { prisma } from "../../../db";
import { confirmZoneCompletion, undoZoneCompletion, zoneCompletionCard } from "../card";
import { createDryRun } from "../dryRun";
import { createLegacyFlights, type LegacyFixture } from "./legacyFlights.fixture";
import { createUser } from "./fixture";
import { pick, rowsOf, waitForRun } from "./helpers";

/**
 * A flight the job wrote by default, without a document or a schedule witness, is marked
 * unconfirmed (owner, 2026-12-13); one the account picked itself is not; undo lifts the mark.
 */
describe("zone completion: the unconfirmed mark", () => {
  let userId: string;
  let fx: LegacyFixture;
  let runId: string;

  beforeAll(async () => {
    userId = await createUser(`zc-unconfirmed-${Date.now()}`);
    fx = await createLegacyFlights(userId);
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
  });

  const marked = async (id: string) =>
    (await prisma.flight.findUniqueOrThrow({ where: { id } })).timeUnconfirmed;

  it("marks a default write, not an explicit pick, and undo restores both", async () => {
    runId = ((await createDryRun(userId)) as { runId: string }).runId;
    const card = await zoneCompletionCard(userId);
    const picked = pick(await rowsOf(runId), fx.wall[0], "semantics")!;
    expect(
      await confirmZoneCompletion(userId, runId, card!.confirmToken!, {
        [picked.id]: "reading:wall",
      })
    ).toBe("started");
    expect(await waitForRun(runId, ["applied", "failed"])).toBe("applied");
    expect(await marked(fx.wall[0])).toBe(false);
    expect(await marked(fx.wall[1])).toBe(true);
    expect(await undoZoneCompletion(userId, runId)).toBe("started");
    expect(await waitForRun(runId, ["undone", "undo_failed"])).toBe("undone");
    expect(await marked(fx.wall[1])).toBe(false);
  });
});
