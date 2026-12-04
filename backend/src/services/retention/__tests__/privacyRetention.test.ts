import { prisma } from "../../../db";
import { deleteSource } from "../../mailIntake/sourceSettings";
import { pruneMailMessages, pruneOrphanImportResults, prunePluginCalls } from "../privacyRetention";

/**
 * Privacy retention (2026-12-04): settled mail-intake rows and old plugin calls are pruned, an
 * open proposal, an open result and an answer a pending stay relies on are not, and a removed
 * mail source takes its candidates' failure rows along instead of leaving them orphaned.
 */
const PREFIX = "privret-";
const NOW = new Date("2026-12-04T03:52:00Z");
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

let userId: string;
let sourceId: string;

async function message(
  key: string,
  ageDays: number,
  status: string,
  extra: { dismissedAt?: Date } = {}
) {
  return prisma.mailIntakeMessage.create({
    data: {
      sourceId,
      userId,
      messageId: `<${key}@example.org>`,
      uid: Math.floor(Math.random() * 1e6),
      status,
      createdAt: daysAgo(ageDays),
      ...extra,
    },
  });
}

const exists = async (id: string) =>
  (await prisma.mailIntakeMessage.count({ where: { id } })) === 1;

beforeAll(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  userId = (
    await prisma.user.create({
      data: { username: `${PREFIX}${Date.now()}`, passwordHash: "synthetic-test-hash" },
    })
  ).id;
});

beforeEach(async () => {
  await prisma.mailIntakeSource.deleteMany({ where: { userId } });
  await prisma.mailImportResult.deleteMany({ where: { userId } });
  await prisma.suggestionPlugin.deleteMany({ where: { userId } });
  await prisma.dawarichStay.deleteMany({ where: { userId } });
  await prisma.userSettings.deleteMany({ where: { userId } });
  sourceId = (
    await prisma.mailIntakeSource.create({
      data: {
        userId,
        kind: "imap_folder",
        host: "imap.example.org",
        port: 993,
        username: "me",
      },
    })
  ).id;
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  await prisma.$disconnect();
});

describe("mail intake retention", () => {
  it("deletes settled rows past the source's retention and keeps open ones, however old", async () => {
    const dismissed = await message("dismissed", 400, "proposed", { dismissedAt: daysAgo(390) });
    const nothing = await message("nothing", 400, "nothing");
    const openProposal = await message("open", 400, "proposed");
    const resolved = await message("resolved", 400, "proposed");
    await prisma.mailImportResult.create({
      data: {
        userId,
        messageId: resolved.id,
        state: "new",
        resolution: "create",
        resolvedAt: daysAgo(395),
      },
    });
    const openResult = await message("open-result", 400, "nothing");
    await prisma.mailImportResult.create({
      data: { userId, messageId: openResult.id, state: "ambiguous" },
    });
    const dismissedOpenResult = await message("dismissed-open", 400, "proposed", {
      dismissedAt: daysAgo(390),
    });
    await prisma.mailImportResult.create({
      data: { userId, messageId: dismissedOpenResult.id, state: "update" },
    });
    const young = await message("young", 30, "nothing");

    expect(await pruneMailMessages(NOW)).toBe(3);
    expect(await exists(dismissed.id)).toBe(false);
    expect(await exists(nothing.id)).toBe(false);
    expect(await exists(resolved.id)).toBe(false);
    expect(await prisma.mailImportResult.count({ where: { messageId: resolved.id } })).toBe(0);
    expect(await exists(openProposal.id)).toBe(true);
    expect(await exists(openResult.id)).toBe(true);
    expect(await exists(young.id)).toBe(true);
    expect(await exists(dismissedOpenResult.id)).toBe(true);
  });

  it("follows the source's own setting, and 0 keeps everything", async () => {
    const mid = await message("mid", 40, "nothing");
    await prisma.mailIntakeSource.update({ where: { id: sourceId }, data: { retentionDays: 0 } });
    const ancient = await message("ancient", 4000, "nothing");
    expect(await pruneMailMessages(NOW)).toBe(0);
    await prisma.mailIntakeSource.update({ where: { id: sourceId }, data: { retentionDays: 30 } });
    expect(await pruneMailMessages(NOW)).toBe(2);
    expect(await exists(mid.id)).toBe(false);
    expect(await exists(ancient.id)).toBe(false);
  });
});

describe("plugin call retention", () => {
  async function plugin() {
    return prisma.suggestionPlugin.create({
      data: { userId, name: "p", url: "https://plugin.example.org", secretEncrypted: "x" },
    });
  }
  const call = (pluginId: string, ageDays: number, outcome = "ok", stopAgeDays = ageDays) =>
    prisma.suggestionPluginCall.create({
      data: {
        pluginId,
        userId,
        at: daysAgo(ageDays),
        outcome,
        stopStartAt: daysAgo(stopAgeDays + 0.1),
        stopEndAt: daysAgo(stopAgeDays),
        lat: 52.5,
        lon: 13.4,
      },
    });

  it("deletes calls older than 90 days by default and leaves the last 24 h the limits count", async () => {
    const p = await plugin();
    const old = await call(p.id, 100, "timeout");
    const oldAnswer = await call(p.id, 120);
    const recent = await call(p.id, 0.1);
    expect(await prunePluginCalls(NOW)).toBe(2);
    const left = await prisma.suggestionPluginCall.findMany({ where: { pluginId: p.id } });
    expect(left.map((c) => c.id)).toEqual([recent.id]);
    expect(left.map((c) => c.id)).not.toContain(old.id);
    expect(left.map((c) => c.id)).not.toContain(oldAnswer.id);
  });

  it("keeps an answer a pending stay suggestion still relies on", async () => {
    const p = await plugin();
    const needed = await call(p.id, 120);
    await prisma.dawarichStay.create({
      data: {
        userId,
        provider: "travtrack",
        fingerprint: "fp-1",
        sourceStartAt: daysAgo(120.1),
        sourceEndAt: daysAgo(120),
        sourceLat: 52.5,
        sourceLon: 13.4,
        startAt: daysAgo(120.1),
        endAt: daysAgo(120),
        lat: 52.5,
        lon: 13.4,
        zone: "Europe/Berlin",
        pointCount: 10,
        evidence: {},
      },
    });
    expect(await prunePluginCalls(NOW)).toBe(0);
    expect(await prisma.suggestionPluginCall.count({ where: { id: needed.id } })).toBe(1);
  });

  it("follows the account's setting, and 0 keeps everything", async () => {
    const p = await plugin();
    await call(p.id, 20);
    await prisma.userSettings.create({ data: { userId, data: {}, pluginCallRetentionDays: 0 } });
    await call(p.id, 4000);
    expect(await prunePluginCalls(NOW)).toBe(0);
    await prisma.userSettings.update({ where: { userId }, data: { pluginCallRetentionDays: 10 } });
    expect(await prunePluginCalls(NOW)).toBe(2);
  });
});

describe("orphaned candidate failure rows (mail_import_results)", () => {
  async function candidateWithFailure() {
    const candidate = await prisma.mailIntakeCandidate.create({
      data: { sourceId, userId, uidValidity: "1", uid: 7, status: "failed" },
    });
    const result = await prisma.mailImportResult.create({
      data: { userId, candidateId: candidate.id, state: "error", errorCode: "download_failed" },
    });
    return result;
  }

  it("a removed mail source takes its candidates' failure rows along", async () => {
    const result = await candidateWithFailure();
    await deleteSource(userId);
    expect(await prisma.mailImportResult.count({ where: { id: result.id } })).toBe(0);
  });

  it("the retention sweeps rows a source removed earlier left behind", async () => {
    const result = await candidateWithFailure();
    // The old removal: the candidate goes, the result keeps only its account.
    await prisma.mailIntakeSource.delete({ where: { id: sourceId } });
    expect(await prisma.mailImportResult.count({ where: { id: result.id } })).toBe(1);
    expect(await pruneOrphanImportResults()).toBeGreaterThanOrEqual(1);
    expect(await prisma.mailImportResult.count({ where: { id: result.id } })).toBe(0);
  });
});
