import { afterAll, beforeEach, describe, expect, it } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { makeAccount, wipeShareTestAccounts, type TestAccount } from "./sharingFixtures";

/** forgejo#441: the inbox badge and the inbox lists must count the same rows. */
describe("sharing — inbox count agrees with the lists", () => {
  let ben: TestAccount;

  beforeEach(async () => {
    await wipeShareTestAccounts();
    ben = await makeAccount("ben");
  });

  afterAll(async () => {
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  const get = (path: string) => request(app).get(`/api/v1${path}`).set("Cookie", ben.cookie);

  it("an undone notice is not counted, and the list reports its total and shown", async () => {
    const base = { userId: ben.id, kind: "updated", after: {} };
    await prisma.shareNotice.createMany({
      data: [
        { ...base },
        { ...base },
        { ...base, readAt: new Date() },
        { ...base, undoneAt: new Date() },
      ],
    });
    const list = (await get("/sharing/notices").expect(200)).body.data;
    expect(list.total).toBe(4);
    expect(list.shown).toBe(list.notices.length);
    const unreadInList = list.notices.filter(
      (n: { readAt: string | null; undoneAt: string | null }) =>
        n.readAt === null && n.undoneAt === null
    ).length;
    const count = (await get("/sharing/inbox/count").expect(200)).body.data;
    expect(count.count).toBe(unreadInList);
    expect(count.count).toBe(2);
  });

  it("counts every unread notice, not only the capped page the list returns", async () => {
    await prisma.shareNotice.createMany({
      data: Array.from({ length: 205 }, () => ({ userId: ben.id, kind: "updated", after: {} })),
    });
    const list = (await get("/sharing/notices").expect(200)).body.data;
    expect(list.shown).toBe(200);
    expect(list.total).toBe(205);
    expect(list.cap).toBe(200);
    expect((await get("/sharing/inbox/count").expect(200)).body.data.count).toBe(205);
  });

  it("the notice list's unreadTotal equals the inbox count, uncapped and without read or undone rows", async () => {
    const base = { userId: ben.id, kind: "updated", after: {} };
    await prisma.shareNotice.createMany({
      data: [
        ...Array.from({ length: 203 }, () => ({ ...base })),
        { ...base, readAt: new Date() },
        { ...base, undoneAt: new Date() },
      ],
    });
    const list = (await get("/sharing/notices").expect(200)).body.data;
    const count = (await get("/sharing/inbox/count").expect(200)).body.data;
    expect(list.shown).toBe(200);
    expect(list.unreadTotal).toBe(203);
    expect(list.unreadTotal).toBe(count.count);
  });
});
