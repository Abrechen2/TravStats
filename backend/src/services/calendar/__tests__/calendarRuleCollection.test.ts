import request from "supertest";
import app from "../../../index";
import { prisma } from "../../../db";
import { generateToken } from "../../../utils/jwt";
import { applyRules, ruleView, type CalendarRuleView } from "../rules";
import { readCaldav } from "../sources";
import { businessSourceOf } from "../../tripSuggestions/purposeEvidence";
import type { CalendarEvent } from "../icsParse";
import type { FetchLike } from "../../egress/boundedFetch";

/**
 * A calendar rule may name one CalDAV collection of its source: the owner's iCloud holds
 * "Arbeit", "Arbeit geblockt" and "Privat", and only the first two are business evidence.
 */

const NOV = { fromMs: Date.UTC(2026, 10, 1), untilMs: Date.UTC(2026, 11, 1) };
const COLLECTIONS = ["Arbeit", "Arbeit geblockt", "Privat"].map((name) => ({
  href: `https://caldav.example.com/cal/${encodeURIComponent(name)}/`,
  name,
}));

const ics = (uid: string) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTART:20261110T090000Z",
    "DTEND:20261110T100000Z",
    `SUMMARY:${uid}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

const fetchImpl: FetchLike = async (url) => {
  const name = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
  const body = `<?xml version="1.0"?><multistatus xmlns="DAV:"><response><href>/x.ics</href><propstat><prop><calendar-data xmlns="urn:ietf:params:xml:ns:caldav"><![CDATA[${ics(name)}]]></calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
  return new Response(body, { status: 207 });
};

async function events(): Promise<CalendarEvent[]> {
  const read = await readCaldav(
    { url: "https://caldav.example.com/", username: "u", password: "p" },
    COLLECTIONS,
    NOV,
    "Europe/Berlin",
    { allowPrivate: false },
    { fetch: fetchImpl }
  );
  return read.events;
}

const rule = (over: Partial<CalendarRuleView>): CalendarRuleView => ({
  id: "r",
  position: 0,
  kind: "calendar",
  sourceId: "icloud",
  collection: null,
  token: null,
  matchMode: "contains",
  purpose: "business",
  nameTemplate: null,
  placeId: null,
  ...over,
});

describe("calendar rule collection", () => {
  it("a CalDAV read tags every event with the collection it came from", async () => {
    const got = await events();
    expect(
      got
        .map((e) => [e.title, e.collection?.name])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    ).toEqual([
      ["Arbeit", "Arbeit"],
      ["Arbeit geblockt", "Arbeit geblockt"],
      ["Privat", "Privat"],
    ]);
  });

  it("a collection-scoped rule matches only its collection, by name or href", async () => {
    const got = await events();
    const work = got.find((e) => e.title === "Arbeit")!;
    const priv = got.find((e) => e.title === "Privat")!;
    const rules = [rule({ collection: "Arbeit" })];
    expect(applyRules(rules, work, "icloud").purpose).toBe("business");
    expect(applyRules(rules, priv, "icloud").ruleId).toBeNull();
    const byHref = [rule({ collection: COLLECTIONS[0].href })];
    expect(applyRules(byHref, work, "icloud").ruleId).toBe("r");
    expect(applyRules(byHref, priv, "icloud").ruleId).toBeNull();
  });

  it("a collection rule never matches an event that carries no collection", () => {
    const bare = { uid: "u", title: "x" } as CalendarEvent;
    expect(applyRules([rule({ collection: "Arbeit" })], bare, "icloud").ruleId).toBeNull();
  });

  it("a rule without a collection still matches the whole source", async () => {
    for (const e of await events())
      expect(applyRules([rule({})], e, "icloud").purpose).toBe("business");
  });

  it("the trip-suggestion business evidence respects the collection", async () => {
    const rules = [
      rule({ id: "a", collection: "Arbeit" }),
      rule({ id: "b", position: 1, collection: "Arbeit geblockt" }),
    ];
    const sources = (await events()).map((e) => {
      const out = applyRules(rules, e, "icloud");
      const evidence = { calendar: { rule: out.ruleId ? { purpose: out.purpose } : undefined } };
      return [e.title, businessSourceOf(evidence)];
    });
    expect(sources.sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ["Arbeit", "calendar"],
      ["Arbeit geblockt", "calendar"],
      ["Privat", null],
    ]);
  });

  it("PUT stores the collection and GET returns it; a keyword rule drops it", async () => {
    const user = await prisma.user.create({
      data: { username: `calcol-${Date.now()}-${Math.random()}`, passwordHash: "x" },
    });
    const source = await prisma.calendarSource.create({
      data: { userId: user.id, label: "iCloud", kind: "caldav" },
    });
    const cookie = `auth_token=${generateToken(user.id)}`;
    const put = await request(app)
      .put("/api/v1/settings/calendar-sources/rules")
      .set("Cookie", cookie)
      .send({
        rules: [
          { kind: "calendar", sourceId: source.id, collection: "Arbeit", purpose: "business" },
          { kind: "keyword", token: "WAR", collection: "Privat", purpose: "business" },
        ],
      });
    expect(put.status).toBe(200);
    expect(put.body.rules.map((r: CalendarRuleView) => r.collection)).toEqual(["Arbeit", null]);
    const get = await request(app)
      .get("/api/v1/settings/calendar-sources/rules")
      .set("Cookie", cookie);
    expect(get.body.rules[0]).toMatchObject({ collection: "Arbeit", sourceId: source.id });
    expect(
      ruleView(await prisma.calendarRule.findFirstOrThrow({ where: { userId: user.id } }))
        .collection
    ).toBe("Arbeit");
    await prisma.user.delete({ where: { id: user.id } });
  });
});
