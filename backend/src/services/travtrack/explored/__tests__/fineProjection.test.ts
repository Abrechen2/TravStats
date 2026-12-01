jest.mock("../../../../db", () => ({ prisma: { $transaction: jest.fn() } }));
jest.mock("../../../locationEvidence/allowed", () => ({
  travTrackDerivationAllowed: jest.fn().mockResolvedValue("ok"),
}));
jest.mock("../../../locationEvidence/derivationRead", () => ({
  readTravTrackDerivation: jest.fn(),
}));
jest.mock("../../../locationEvidence/generation", () => ({
  historyGeneration: jest.fn().mockResolvedValue(1),
}));
jest.mock("../../lock", () => ({ takeTravTrackLock: jest.fn() }));
jest.mock("../../dirtyDays", () => ({
  ...jest.requireActual("../../dirtyDays"),
  pendingDirtyDays: jest.fn(),
  contextWindow: jest.fn().mockResolvedValue({}),
  ackDirtyDay: jest.fn().mockResolvedValue(true),
}));
import { prisma } from "../../../../db";
import { readTravTrackDerivation } from "../../../locationEvidence/derivationRead";
import { ackDirtyDay, EXPLORED_BIT, pendingDirtyDays } from "../../dirtyDays";
import { projectExploredCells, exploredOnHistoryDeleted } from "../project";
import { tileOf } from "../cells";

it("backfills legacy completed days within the scheduler budget, deriving both levels from the same privacy-filtered read", async () => {
  const day = "2026-10-12";
  const start = new Date(`${day}T00:00:00Z`);
  const point = { lat: 52.5, lon: 13.4, atMs: start.getTime() + 1000, inFlight: false };
  jest.mocked(pendingDirtyDays).mockResolvedValue([{ day, version: 1n }]);
  // The derivation boundary supplies only retained, privacy-filtered positions.
  jest.mocked(readTravTrackDerivation).mockResolvedValue({
    generation: 1,
    points: [point, { ...point, lat: 48, inFlight: true }],
    coverage: "complete",
  } as never);
  const cells = () => ({ deleteMany: jest.fn(), createMany: jest.fn() });
  const tx = {
    travTrackDirtyDay: { findUnique: jest.fn().mockResolvedValue({ version: 1n, done: 31 }) },
    travTrackExploredCell: cells(),
    travTrackExploredFineCell: cells(),
  };
  jest
    .mocked(prisma.$transaction)
    .mockImplementation(
      async (run: unknown) => (run as (db: unknown) => Promise<unknown>)(tx) as never
    );
  expect(await projectExploredCells("owner", { maxDays: 1 })).toMatchObject({
    status: "done",
    projected: 1,
  });
  expect(pendingDirtyDays).toHaveBeenCalledWith("owner", EXPLORED_BIT, 1);
  expect(readTravTrackDerivation).toHaveBeenCalledTimes(1);
  for (const [table, zoom] of [
    [tx.travTrackExploredCell, 14],
    [tx.travTrackExploredFineCell, 17],
  ] as const) {
    expect(table.createMany).toHaveBeenCalledWith({
      data: [{ userId: "owner", day: start, ...tileOf(point.lat, point.lon, zoom) }],
    });
  }
  expect(ackDirtyDay).toHaveBeenCalledWith(tx, "owner", { day, version: 1n }, EXPLORED_BIT);
  await exploredOnHistoryDeleted(tx as never, "owner", [day]);
  expect(tx.travTrackExploredFineCell.deleteMany.mock.lastCall).toEqual(
    tx.travTrackExploredCell.deleteMany.mock.lastCall
  );
});
