/**
 * What a dismissal teaches: only "Werbung" learns, always a narrow, reversible rule, and one
 * dismissal never blocks a whole mixed sender (owner, 2026-11-29).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "@jest/globals";

import { prisma } from "../../../../db";
import { hashPassword } from "../../../../utils/password";
import {
  addRule,
  deleteRule,
  learnFromDismissal,
  listRules,
  loadRuleSet,
  ruleVerdict,
} from "../rules";

describe("learning from a dismissal", () => {
  let userId: string;

  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: {
          username: `mrl-${Date.now()}`,
          passwordHash: await hashPassword("password123"),
        },
      })
    ).id;
  });
  beforeEach(async () => {
    await prisma.mailIntakeRule.deleteMany({ where: { userId } });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("an advert from a mixed sender blocks that subject from that address, never its bookings", async () => {
    const rule = await learnFromDismissal(
      userId,
      {
        from: "keine-antwort@berge-meer.de",
        subject: "Angebote der Woche KW 12",
        profile: "mixed",
      },
      "marketing"
    );
    expect(rule).toMatchObject({ scope: "address", origin: "learned", reason: "marketing" });
    expect(rule!.subjectStem).not.toBe("");
    const set = await loadRuleSet(userId);
    expect(ruleVerdict(set, "keine-antwort@berge-meer.de", "Angebote der Woche KW 13")).toBe(
      "deny"
    );
    expect(ruleVerdict(set, "keine-antwort@berge-meer.de", "Berge & Meer, Ihre Buchung")).toBe(
      null
    );
    expect(ruleVerdict(set, "service@berge-meer.de", "Angebote der Woche KW 13")).toBe(null);
  });

  it("an advert from an advertising-only address blocks that exact address, not its domain", async () => {
    await learnFromDismissal(
      userId,
      { from: "deals@travel.example", subject: "Sale", profile: "unknown" },
      "marketing"
    );
    const set = await loadRuleSet(userId);
    expect(ruleVerdict(set, "deals@travel.example", "Anything")).toBe("deny");
    expect(ruleVerdict(set, "booking@travel.example", "Anything")).toBe(null);
  });

  it("'schon drin' and 'nicht meins' teach nothing about the sender", async () => {
    for (const reason of ["already", "not_mine"] as const) {
      expect(
        await learnFromDismissal(
          userId,
          { from: "x@hotel.example", subject: "Ihre Buchung", profile: "transactional" },
          reason
        )
      ).toBeNull();
    }
    expect(await listRules(userId)).toHaveLength(0);
  });

  it("a learned rule is reversible: deleting it lets the mail through again", async () => {
    const rule = await learnFromDismissal(
      userId,
      { from: "deals@travel.example", subject: "Sale", profile: "unknown" },
      "marketing"
    );
    await deleteRule(userId, rule!.id);
    expect(ruleVerdict(await loadRuleSet(userId), "deals@travel.example", "Sale")).toBe(null);
  });

  it("a user rule replaces its opposite at the same place, and a bad value is refused", async () => {
    await addRule(userId, "deny", "news@a.example");
    await addRule(userId, "allow", "news@a.example");
    expect((await listRules(userId)).map((r) => r.effect)).toEqual(["allow"]);
    await expect(addRule(userId, "deny", "not a sender")).rejects.toMatchObject({
      code: "MAIL_RULE_INVALID",
    });
  });
});
