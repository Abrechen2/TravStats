import { CHECK_CATALOGUE, CHECK_IDS, NOTE_CATALOGUE } from "../../../shared/readinessCatalogue";
import { CHECK_ACTION_CODES, NOTE_NO_ACTION_CODES, READINESS_ACTION_CODES } from "../actionCodes";
import { localizeReadinessView, readinessLanguageOf, type ReadinessLanguage } from "../localize";
import type { ReadinessItem, ReadinessNote, ReadinessView } from "../evaluate";

const item = (over: Partial<ReadinessItem> = {}): ReadinessItem => ({
  id: "admin.smtp",
  revision: 1,
  scope: "admin",
  severity: "recommended",
  status: "needsAction",
  checkedAt: "2026-12-06T10:30:00.000Z",
  count: null,
  titleKey: "checks.adminSmtp.title",
  consequenceKey: "checks.adminSmtp.consequence",
  actionKey: null,
  entryList: false,
  failure: null,
  action: "/settings/email",
  blockedBy: null,
  optOutAllowed: true,
  userState: null,
  ...over,
});
const note = (over: Partial<ReadinessNote> = {}): ReadinessNote => ({
  id: "2.8.0.friendsMerged",
  version: "2.8.0",
  audience: "user",
  beforeKey: "notes.v280FriendsMerged.before",
  afterKey: "notes.v280FriendsMerged.after",
  action: null,
  noActionReason: "x",
  acknowledged: false,
  open: true,
  ...over,
});
const view = (items: ReadinessItem[], notes: ReadinessNote[]): ReadinessView =>
  ({ runningVersion: "x", summary: {}, items, notes, invitation: {}, banner: {} }) as ReadinessView;
const run = (lang: ReadinessLanguage, items: ReadinessItem[], notes: ReadinessNote[] = []) =>
  localizeReadinessView(view(items, notes), lang, "Asia/Tokyo");

describe("readiness text, codes and times on the wire (the app shows server words)", () => {
  it("serves the catalogue copy in the requested language", () => {
    expect(run("de", [item()]).items[0].text).toMatchObject({
      title: "E-Mail-Versand ist nicht eingerichtet",
      actionLabel: "Öffnen",
    });
    expect(run("en", [item()]).items[0].text.title).not.toBe(
      run("de", [item()]).items[0].text.title
    );
  });

  it("fills the count into a plural title and the button label", () => {
    const row = item({
      id: "user.railStraight",
      titleKey: "checks.userRailStraight.title",
      consequenceKey: "checks.userRailStraight.consequence",
      actionKey: "checks.userRailStraight.action",
      count: 1,
    });
    const [one] = run("de", [row]).items;
    const [many] = run("de", [{ ...row, count: 4 }]).items;
    expect(one.text.title).toBe("1 Bahnfahrt als Luftlinie");
    expect(many.text.title).toBe("4 Bahnfahrten als Luftlinie");
    expect(many.text.actionLabel).not.toMatch(/{{/);
  });

  it("gives a blocked item no button, no code", () => {
    const [blocked] = run("de", [item({ action: null, blockedBy: "admin.smtp" })]).items;
    expect(blocked.text.actionLabel).toBeNull();
    expect(blocked.actionCode).toBeNull();
  });

  it("carries checkedAt and the snooze end as TimeValue in the profile zone", () => {
    const [row] = run("de", [
      item({ userState: { kind: "snoozed", until: "2026-12-07T10:30:00.000Z" } }),
    ]).items;
    expect(row.times.checkedAt).toMatchObject({
      utc: "2026-12-06T10:30:00.000Z",
      zone: "Asia/Tokyo",
      offset: "+09:00",
      local: "2026-12-06T19:30:00",
    });
    expect(row.times.until?.local).toBe("2026-12-07T19:30:00");
    expect(run("de", [item({ checkedAt: null })]).items[0].times).toEqual({
      checkedAt: null,
      until: null,
    });
  });

  it("names a note's reason by code and in words; a note with an action has neither", () => {
    const [plain, acted] = run(
      "en",
      [],
      [
        note(),
        note({
          id: "2.8.0.backupsAlwaysOn",
          action: { kind: "check", checkId: "admin.backup" },
          noActionReason: null,
        }),
      ]
    ).notes;
    expect(plain.noActionCode).toBe("mergedAutomatically");
    expect(plain.noActionText).toMatch(/Merged automatically/);
    expect(plain.text.actionLabel).toBeNull();
    expect(acted.noActionCode).toBeNull();
    expect(acted.noActionText).toBeNull();
    expect(acted.text.actionLabel).toBe("Open");
  });

  it("reads Accept-Language: de by default and for anything but English", () => {
    const req = (header?: string) => ({
      acceptsLanguages: (...l: string[]) =>
        !header ? l[0] : (l.find((x) => header.startsWith(x)) ?? false),
    });
    expect(readinessLanguageOf(req() as never)).toBe("de");
    expect(readinessLanguageOf(req("fr") as never)).toBe("de");
    expect(readinessLanguageOf(req("en") as never)).toBe("en");
  });
});

describe("the catalogue is fully covered by copy and codes", () => {
  it("every check id has an action code, and an entry list always reviews entries", () => {
    expect(Object.keys(CHECK_ACTION_CODES).sort()).toEqual([...CHECK_IDS].sort());
    for (const c of CHECK_CATALOGUE) {
      expect(READINESS_ACTION_CODES).toContain(CHECK_ACTION_CODES[c.id]);
      if (c.entryList) expect(CHECK_ACTION_CODES[c.id]).toBe("reviewEntries");
    }
  });

  it("one settings path is one code, so a code never means two destinations", () => {
    const byPath = new Map<string, string>();
    for (const c of CHECK_CATALOGUE) {
      const code = CHECK_ACTION_CODES[c.id];
      expect(byPath.get(c.action) ?? code).toBe(code);
      byPath.set(c.action, code);
    }
  });

  it("every note without an action has a no-action code, and none with one has", () => {
    for (const n of NOTE_CATALOGUE) {
      expect(NOTE_NO_ACTION_CODES[n.id] !== undefined).toBe(n.action === null);
    }
  });

  it.each(["de", "en"] as const)(
    "%s copy resolves for every item and note, with no raw placeholder left",
    (lang) => {
      const items = CHECK_CATALOGUE.map((c) =>
        item({
          id: c.id,
          titleKey: c.titleKey,
          consequenceKey: c.consequenceKey,
          actionKey: c.actionKey,
          count: 3,
        })
      );
      const notes = NOTE_CATALOGUE.map((n) =>
        note({ id: n.id, beforeKey: n.beforeKey, afterKey: n.afterKey, action: n.action })
      );
      const out = run(lang, items, notes);
      for (const row of out.items) {
        for (const text of [row.text.title, row.text.description, row.text.actionLabel]) {
          expect(text).toEqual(expect.any(String));
          expect(text).not.toMatch(/{{/);
        }
      }
      for (const row of out.notes) {
        expect(row.text.title).toEqual(expect.any(String));
        expect(row.text.description).toEqual(expect.any(String));
        if (row.noActionCode) expect(row.noActionText).toEqual(expect.any(String));
      }
    }
  );
});
