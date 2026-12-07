import { prisma } from "../../../db";
import { SHARE_TX_TIMEOUT_MS } from "../../sharing/propagate";
import { revertLodgingImportBatch } from "../lodgingImportBatches";

jest.mock("../../../db", () => ({
  prisma: { $transaction: jest.fn(async () => ({ deletedLodgings: 0, deletedStays: 0 })) },
}));

describe("revertLodgingImportBatch", () => {
  it("gives its share-propagating transaction the share timeout, not Prisma's 5 s default", async () => {
    await revertLodgingImportBatch("user-1", "batch-1").catch(() => undefined);
    const transaction = prisma.$transaction as unknown as jest.Mock;
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction.mock.calls[0][1]).toMatchObject({
      isolationLevel: "Serializable",
      timeout: SHARE_TX_TIMEOUT_MS,
    });
  });
});
