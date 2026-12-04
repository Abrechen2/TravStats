import request from "supertest";
import app from "../../../index";
import { prisma } from "../../../db";
import { generateToken } from "../../../utils/jwt";
import { applyRules, listRules, replaceRules, ruleView } from "../rules";
import { withCalendar, type CalendarMatch } from "../../travtrack/visits/calendarMatch";
import { deleteCustomPurpose, updateCustomPurpose } from "../../purpose/customPurposes";
import type { CalendarEvent } from "../icsParse";

/**
 * A calendar rule names a purpose of the account's catalogue (2026-12-04, sources spec G1). The
 * kind stays the counting axis: a custom purpose counts as its declared base group for the
 * business gate (`purpose = business`) and the statistics, and the key travels beside it.
 */
const PREFIX = "calrule-purpose-";
const T0 = Date.UTC(2026, 10, 10, 9);
const event: CalendarEvent = {
  uid: "u",
  title: "PRJ Musterfirma",
  location: null,
  startMs: T0,
  endMs: T0 + 3_600_000,
  allDay: false,
  startDay: null,
  endDay: null,
};

let userId: string;
let otherId: string;
let sourceId: string;
let customKey: string;
let customId: string;
let foreignKey: string;

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { username: `${PREFIX}${Date.now()}`, passwordHash: "x" },
  });
  const other = await prisma.user.create({
    data: { username: `${PREFIX}other-${Date.now()}`, passwordHash: "x" },
  });
  userId = user.id;
  otherId = other.id;
  sourceId = (
    await prisma.calendarSource.create({ data: { userId, label: "Arbeit", kind: "caldav" } })
  ).id;
  const foreign = await prisma.customPurpose.create({
    data: { userId: otherId, name: "Fremd", kind: "business", color: "#111111", icon: "briefcase" },
  });
  foreignKey = `custom:${foreign.id}`;
});
beforeEach(async () => {
  await prisma.calendarRule.deleteMany({ where: { userId } });
  await prisma.customPurpose.deleteMany({ where: { userId } });
  const custom = await prisma.customPurpose.create({
    data: { userId, name: "Projektbesuch", kind: "business", color: "#123456", icon: "briefcase" },
  });
  customId = custom.id;
  customKey = `custom:${custom.id}`;
});
afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
});

const keywordRule = (over: Record<string, unknown>) => ({
  kind: "keyword" as const,
  token: "PRJ",
  matchMode: "startsWith" as const,
  ...over,
});

describe("calendar rule with a catalogue purpose", () => {
  it("a custom purpose on a rule resolves to its base group for the business gate", async () => {
    const [row] = await replaceRules(userId, [keywordRule({ purposeKey: customKey })]);
    expect(row).toMatchObject({ purpose: "business", purposeKey: customKey });
    // What `calendarEvidenceCache` and `workSetupOf` count: the kind.
    expect(await prisma.calendarRule.count({ where: { userId, purpose: "business" } })).toBe(1);
    const outcome = applyRules([ruleView(row)], event, sourceId);
    expect(outcome).toMatchObject({ purpose: "business", purposeKey: customKey });
    const match: CalendarMatch = {
      evidence: { uidHash: "h1", match: "context" } as CalendarMatch["evidence"],
      purpose: outcome.purpose,
      purposeKey: outcome.purposeKey,
      name: outcome.name,
      place: null,
    };
    expect(withCalendar({}, match)).toMatchObject({
      suggestedPurpose: "business",
      suggestedPurposeFrom: "calendar",
      suggestedPurposeKey: customKey,
    });
  });

  it("a built-in key sets its kind; an old rule with a bare kind keeps working without a key", async () => {
    const rows = await replaceRules(userId, [
      keywordRule({ purposeKey: "builtin:trade_fair" }),
      keywordRule({ token: "WAR", purpose: "business" }),
    ]);
    expect(rows.map(ruleView)).toEqual([
      expect.objectContaining({ purpose: "business", purposeKey: "builtin:trade_fair" }),
      expect.objectContaining({ purpose: "business", purposeKey: null }),
    ]);
    expect(applyRules(rows.map(ruleView), { ...event, title: "WAR X" }, sourceId)).toMatchObject({
      purpose: "business",
      purposeKey: null,
    });
  });

  it("refuses another account's purpose, an unknown key and a kind that contradicts the key", async () => {
    for (const r of [
      keywordRule({ purposeKey: foreignKey }),
      keywordRule({ purposeKey: "custom:00000000-0000-4000-8000-000000000000" }),
      keywordRule({ purposeKey: "builtin:nope" }),
      keywordRule({ purposeKey: customKey, purpose: "private" }),
    ])
      await expect(replaceRules(userId, [r])).rejects.toMatchObject({ code: "PURPOSE_UNKNOWN" });
    expect(await listRules(userId)).toHaveLength(0);
  });

  it("a re-kinded custom purpose carries its new kind onto the rule; a deleted one leaves the kind", async () => {
    await replaceRules(userId, [keywordRule({ purposeKey: customKey })]);
    const finding = await prisma.dawarichStay.create({
      data: {
        userId,
        provider: "travtrack",
        fingerprint: `${PREFIX}finding`,
        sourceStartAt: new Date(T0),
        sourceEndAt: new Date(T0 + 3_600_000),
        sourceLat: 48,
        sourceLon: 11,
        zone: "Europe/Berlin",
        pointCount: 10,
        startAt: new Date(T0),
        endAt: new Date(T0 + 3_600_000),
        lat: 48,
        lon: 11,
        evidence: {
          suggestedPurpose: "business",
          suggestedPurposeFrom: "calendar",
          suggestedPurposeKey: customKey,
        },
      },
    });
    await updateCustomPurpose(userId, customId, { kind: "private" });
    // The finding stops counting as business evidence with the purpose it carries.
    expect(
      (await prisma.dawarichStay.findUniqueOrThrow({ where: { id: finding.id } })).evidence
    ).toMatchObject({ suggestedPurpose: "private", suggestedPurposeKey: customKey });
    expect((await listRules(userId))[0]).toMatchObject({
      purpose: "private",
      purposeKey: customKey,
    });
    expect(await deleteCustomPurpose(userId, customId)).toBe("deleted");
    expect((await listRules(userId))[0]).toMatchObject({ purpose: "private", purposeKey: null });
  });

  it("PUT and GET carry purposeKey", async () => {
    const cookie = `auth_token=${generateToken(userId)}`;
    const put = await request(app)
      .put("/api/v1/settings/calendar-sources/rules")
      .set("Cookie", cookie)
      .send({ rules: [keywordRule({ purposeKey: customKey })] });
    expect(put.status).toBe(200);
    expect(put.body.rules[0]).toMatchObject({ purpose: "business", purposeKey: customKey });
    const bad = await request(app)
      .put("/api/v1/settings/calendar-sources/rules")
      .set("Cookie", cookie)
      .send({ rules: [keywordRule({ purposeKey: foreignKey })] });
    expect(bad.status).toBe(400);
  });
});
