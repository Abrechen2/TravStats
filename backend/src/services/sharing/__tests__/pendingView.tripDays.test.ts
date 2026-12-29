import { afterAll, beforeEach, describe, expect, it } from "@jest/globals";

import { prisma } from "../../../db";
import { makeAccount, wipeShareTestAccounts } from "../../../routes/__tests__/sharingFixtures";
import { listPendingItems } from "../pending/view";

/** forgejo#469: the inbox view carries what the far-entry warning needs. Invented data. */
describe("pending view — trip days and entry day", () => {
  beforeEach(wipeShareTestAccounts);
  afterAll(async () => {
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  it("serialises the receiving trip's local days (anchor dates only as fallback) and a create's start day", async () => {
    const ben = await makeAccount("ben-pendingdays");
    const anna = await makeAccount("anna-pendingdays");
    const group = await prisma.tripShareGroup.create({ data: { createdById: anna.id } });
    const trip = await prisma.trip.create({
      data: {
        userId: ben.id,
        name: "Frühling",
        startDay: new Date("2026-03-04T00:00:00Z"),
        endDay: new Date("2026-03-08T00:00:00Z"),
        startDate: new Date("2026-03-03T23:00:00Z"),
        endDate: new Date("2026-03-08T22:00:00Z"),
      },
    });
    const item = await prisma.sharePendingItem.create({
      data: {
        userId: ben.id,
        groupId: group.id,
        tripId: trip.id,
        senderKey: `user:${anna.id}`,
        author: { kind: "user", id: anna.id },
      },
    });
    const create = (entityType: string, key: string, facts: object) =>
      prisma.sharePendingChange.create({
        data: {
          itemId: item.id,
          kind: "create",
          entityType,
          entityKey: key,
          after: { facts, label: key, zones: {} },
          label: key,
        },
      });
    await create("rail", "k-rail", { departureTime: "2006-06-11T08:00:00.000Z" });
    await create("document", "k-doc", { issuedOn: "2026-01-05T00:00:00.000Z" });

    const [view] = await listPendingItems(ben.id);
    expect(view.tripStartDay).toBe("2026-03-04");
    expect(view.tripEndDay).toBe("2026-03-08");
    const by = (key: string) => view.changes.find((c) => c.label === key)!;
    expect(by("k-rail").entryDay).toBe("2006-06-11");
    expect(by("k-doc").entryDay).toBeNull();
  });
});
