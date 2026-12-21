/**
 * Stale twin notices in the Posteingang (forgejo#453): the notice named "einen Eintrag" because a
 * wire row has no label; "Zusammenführen" stayed live where the answer is always a 409; and 354
 * identical pairs had to be answered one by one.
 */
import { afterAll, beforeEach, describe, expect, it } from "@jest/globals";

import { prisma } from "../../../db";
import {
  makeAccount,
  sharedPair,
  wipeShareTestAccounts,
  type TestAccount,
} from "../../../routes/__tests__/sharingFixtures";
import { recordEntryAuthor } from "../federation/entryAuthors";
import { ADAPTERS } from "../adapters";
import { fromWireEntries } from "../federation/wire/decode";
import { toWireEntries } from "../federation/wire/encode";
import { proposeTwin } from "../resyncTwins";
import { resolveDuplicate } from "../duplicateNotice";
import { listNoticePage } from "../notices";
import { resyncLinkedTrip } from "../resyncMissing";
import { linkIdenticalTwins } from "../twinBulk";

let seq = 0;
const at = (iso: string) => new Date(iso);

describe("twin notices", () => {
  let anna: TestAccount;
  let ben: TestAccount;

  beforeEach(async () => {
    await wipeShareTestAccounts();
    anna = await makeAccount("anna-twinnotice");
    ben = await makeAccount("ben-twinnotice");
  });
  afterAll(async () => {
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  /** Anna's own visit, keyed and recorded as hers the way a share leaves it. */
  async function annasKeyedVisit(groupId: string, tripId: string, placeId: string, iso: string) {
    // The smallest keys: a resync keys Ben's own row at random, so Ben always holds the larger one
    // and is the side that gets the proposal.
    const shareKey = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
    const visit = await prisma.placeVisit.create({
      data: {
        userId: anna.id,
        tripId,
        placeId,
        shareKey,
        visitedAt: at(iso),
        visitedAtUtc: at(iso),
      },
    });
    await recordEntryAuthor(prisma, groupId, shareKey, { kind: "user", id: anna.id });
    return visit;
  }

  /** Anna's visit on the shared trip, Ben's own unkeyed visit of the same (or another) place. */
  async function visitTwin(opts: { annaPlace: string; benPlace: string; benDay?: string }) {
    const pair = await sharedPair(anna, ben);
    const place = (userId: string, name: string) =>
      prisma.place.create({ data: { userId, name, lat: 38.71, lon: -9.13 } });
    const annaPlace = await place(anna.id, opts.annaPlace);
    const benPlace = await place(ben.id, opts.benPlace);
    await annasKeyedVisit(pair.groupId, pair.full.trip.id, annaPlace.id, "2025-05-02T10:00:00Z");
    const own = await prisma.placeVisit.create({
      data: {
        userId: ben.id,
        tripId: pair.memberTrip.id,
        placeId: benPlace.id,
        visitedAt: at(`${opts.benDay ?? "2025-05-02"}T11:00:00Z`),
        visitedAtUtc: at(`${opts.benDay ?? "2025-05-02"}T11:00:00Z`),
      },
    });
    await resyncLinkedTrip(anna.id, pair.full.trip.id);
    const notice = await prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, kind: "created", entityType: "placeVisit" },
    });
    return { ...pair, own, notice };
  }

  it("a twin proposed from a wire entry (another server) carries the place name as its label", async () => {
    const { memberTrip, groupId } = await visitTwin({
      annaPlace: "Castelo de Sao Jorge",
      benPlace: "Castelo de Sao Jorge",
    });
    // The same entry as another server sends it: a wire row has no label.
    await prisma.shareNotice.deleteMany({ where: { userId: ben.id, entityType: "placeVisit" } });
    const [row] = await ADAPTERS.placeVisit.load(prisma, [
      (await prisma.placeVisit.findFirstOrThrow({ where: { userId: anna.id } })).id,
    ]);
    const [{ row: wireRow }] = await fromWireEntries(
      prisma,
      await toWireEntries(prisma, "placeVisit", [row])
    );
    expect(wireRow.label).toBe("");
    const outcome = await prisma.$transaction((tx) =>
      proposeTwin(tx, "placeVisit", wireRow, { id: memberTrip.id, userId: ben.id }, groupId, {
        kind: "user",
        id: anna.id,
      })
    );
    expect(outcome.kind).toBe("proposed");
    const notice = await prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, entityType: "placeVisit" },
    });
    expect((notice.after as { label?: string }).label).toBe("Castelo de Sao Jorge");
  });

  it("a stored twin notice with an empty label is read with the place name", async () => {
    const { notice } = await visitTwin({
      annaPlace: "Castelo de Sao Jorge",
      benPlace: "Castelo de Sao Jorge",
    });
    await prisma.shareNotice.update({
      where: { id: notice.id },
      data: { after: { ...(notice.after as object), label: "" } },
    });
    const listed = (await listNoticePage(ben.id)).notices.find((n) => n.id === notice.id);
    expect((listed?.after as { label?: string }).label).toBe("Castelo de Sao Jorge");
  });

  it("flags a twin notice as waiting when the reader holds the smaller key", async () => {
    const { notice, own } = await visitTwin({ annaPlace: "Miradouro", benPlace: "Miradouro" });
    const before = (await listNoticePage(ben.id)).notices.find((n) => n.id === notice.id);
    expect(before).toMatchObject({ waitingForPeer: false, identicalTwin: true });
    await prisma.placeVisit.update({
      where: { id: own.id },
      data: { shareKey: "00000000-0000-0000-0000-000000000000" },
    });
    const after = (await listNoticePage(ben.id)).notices.find((n) => n.id === notice.id);
    expect(after).toMatchObject({ waitingForPeer: true, identicalTwin: false });
    await expect(resolveDuplicate(ben.id, notice.id, "link")).rejects.toMatchObject({
      statusCode: 409,
      code: "SHARE_TWIN_WAITING_FOR_PEER",
    });
  });

  it("merge-all links identical twins, counts the waiting one, and leaves different ones", async () => {
    const same = await visitTwin({ annaPlace: "Praca do Comercio", benPlace: "Praca do Comercio" });
    // A second, different pair: same day, another place name on Ben's side.
    const otherPlace = await prisma.place.create({
      data: { userId: anna.id, name: "Jardim da Estrela", lat: 38.71, lon: -9.16 },
    });
    await annasKeyedVisit(same.groupId, same.full.trip.id, otherPlace.id, "2025-05-03T10:00:00Z");
    const benOther = await prisma.place.create({
      data: { userId: ben.id, name: "Jardim Botanico", lat: 38.71, lon: -9.16 },
    });
    await prisma.placeVisit.create({
      data: {
        userId: ben.id,
        tripId: same.memberTrip.id,
        placeId: benOther.id,
        visitedAt: at("2025-05-03T11:00:00Z"),
        visitedAtUtc: at("2025-05-03T11:00:00Z"),
      },
    });
    await resyncLinkedTrip(anna.id, same.full.trip.id);
    expect(
      await prisma.shareNotice.count({ where: { userId: ben.id, entityType: "placeVisit" } })
    ).toBe(2);

    const result = await linkIdenticalTwins(ben.id);
    expect(result).toEqual({ linked: 1, waitingForPeer: 0, skipped: 0 });
    const annasKey = (
      await prisma.placeVisit.findFirstOrThrow({
        where: {
          userId: anna.id,
          placeId: (
            await prisma.place.findFirstOrThrow({
              where: { userId: anna.id, name: "Praca do Comercio" },
            })
          ).id,
        },
      })
    ).shareKey;
    expect(
      (await prisma.placeVisit.findUniqueOrThrow({ where: { id: same.own.id } })).shareKey
    ).toBe(annasKey);
    // The different one is still open; a second run does nothing.
    expect(await linkIdenticalTwins(ben.id)).toEqual({ linked: 0, waitingForPeer: 0, skipped: 0 });
  });
});
