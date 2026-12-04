import { buildSourceCards } from "../cards";
import type { SourcesFacts } from "../facts";
import { setupFactsOf } from "../overview";

/**
 * The board's states, walked without a database (spec 2026-12-04, phase 2). Every
 * quiet card names a stable reason; a group that could not be read is `unknown`,
 * never "nothing set up".
 */

function readyFacts(): SourcesFacts {
  return {
    demo: false,
    isAdmin: false,
    calendar: {
      ok: true,
      value: {
        sources: [
          {
            enabled: true,
            lastStatus: "ok",
            lastErrorCode: null,
            lastCheckedAt: new Date("2026-12-03T10:00:00Z"),
          },
        ],
        blocked: null,
      },
    },
    calendarRules: { ok: true, value: 2 },
    mail: {
      ok: true,
      value: {
        off: null,
        source: {
          enabled: true,
          host: "imap.example.org",
          authservId: "mx.example.org",
          lastError: null,
          lastErrorAt: null,
          lastOkAt: new Date("2026-12-03T09:00:00Z"),
        },
        address: false,
        senderDomains: 172,
        languages: ["DE", "EN"],
      },
    },
    plugins: {
      ok: true,
      value: {
        plugins: [{ enabled: true, lastOutcome: "ok", lastCalledAt: null, lastErrorAt: null }],
        blocked: null,
      },
    },
    photos: {
      ok: true,
      value: { connected: [{ id: "immich", lastTest: null }], allBlocked: false, notLent: false },
    },
    readiness: { ok: true, value: new Map() },
    workSetup: {
      ok: true,
      value: { calendarBusinessRule: true, plugin: true, calendarUnavailable: null },
    },
    chains: { ok: true, value: { rules: 1, pending: 3 } },
    switches: {
      ok: true,
      value: {
        trips: true,
        tripPurposes: {
          business: { enabled: true, requireEvidence: true },
          private: { enabled: true },
        },
        stays: true,
        journeySuggestions: true,
      },
    },
    location: { ok: true, value: { travTrackHeld: true, locationSourceHeld: true } },
  };
}

const cardOf = (facts: SourcesFacts, id: string) => {
  const card = buildSourceCards(facts).find((c) => c.id === id);
  if (!card) throw new Error(id);
  return card;
};

describe("buildSourceCards", () => {
  it("a set-up account: every card is active and none carries an idle reason", () => {
    const cards = buildSourceCards(readyFacts());
    expect(cards).toHaveLength(14);
    for (const c of cards) {
      expect(["ready", "info"]).toContain(c.state);
      expect(c.idleReason).toBeNull();
    }
    expect(cardOf(readyFacts(), "calendar").lastSuccessAt).toBe("2026-12-03T10:00:00.000Z");
    expect(cardOf(readyFacts(), "mail").lastSuccessAt).toBe("2026-12-03T09:00:00.000Z");
    expect(cardOf(readyFacts(), "chains").values).toEqual({ count: 1, pending: 3 });
  });

  it("calendar with an unconfirmed geocoder is info and says lookups wait for the confirmation", () => {
    const base = readyFacts();
    if (!base.calendar.ok) throw new Error("fixture");
    const f: SourcesFacts = {
      ...base,
      calendar: { ok: true, value: { ...base.calendar.value, geocodeStatus: "needsConfirmation" } },
    };
    expect(cardOf(f, "calendar")).toMatchObject({ state: "info" });
    expect(cardOf(f, "calendar").code).toBe("ready.calendarGeocodeUnconfirmed");
  });

  it("photos: a library the account may not use is 'not available', not 'none connected'", () => {
    const f: SourcesFacts = {
      ...readyFacts(),
      photos: { ok: true, value: { connected: [], allBlocked: false, notLent: true } },
    };
    expect(cardOf(f, "photos")).toMatchObject({
      state: "idle",
      idleReason: "reason.photos.notAvailable",
    });
  });

  it("trip suggestions stay ready when business lacks evidence but private can still be proposed", () => {
    const base = readyFacts();
    const noEvidence = {
      ok: true as const,
      value: { calendarBusinessRule: false, plugin: false, calendarUnavailable: null },
    };
    if (!base.switches.ok) throw new Error("fixture");
    const withPrivate: SourcesFacts = { ...base, workSetup: noEvidence };
    expect(cardOf(withPrivate, "tripSuggestions").state).toBe("ready");
    const privateOff: SourcesFacts = {
      ...withPrivate,
      switches: {
        ok: true,
        value: {
          ...base.switches.value,
          tripPurposes: { ...base.switches.value.tripPurposes, private: { enabled: false } },
        },
      },
    };
    expect(cardOf(privateOff, "tripSuggestions")).toMatchObject({
      state: "idle",
      idleReason: "reason.trips.noEvidence",
    });
  });

  it("a group that could not be read is unknown, never 'nothing set up'", () => {
    const f = { ...readyFacts(), calendar: { ok: false as const } };
    expect(cardOf(f, "calendar")).toMatchObject({
      state: "unknown",
      idleReason: "reason.unreadable",
    });
    expect(cardOf(f, "calendarRules").state).toBe("unknown");
  });

  it("the server's internet switch idles the calendar and the plugins with its own reason", () => {
    const f = readyFacts();
    const blocked: SourcesFacts = {
      ...f,
      calendar: { ok: true, value: { sources: [], blocked: "internet_off" } },
      plugins: { ok: true, value: { plugins: [], blocked: "service_off" } },
    };
    expect(cardOf(blocked, "calendar").idleReason).toBe("reason.internetOff");
    expect(cardOf(blocked, "plugins").idleReason).toBe("reason.serviceOff");
  });

  it("a failing plugin is an error with its outcome; an empty answer is not a failure", () => {
    const f = readyFacts();
    const at = new Date("2026-12-02T12:00:00Z");
    const plugin = (lastOutcome: string) => ({
      ...f,
      plugins: {
        ok: true as const,
        value: {
          plugins: [{ enabled: true, lastOutcome, lastCalledAt: null, lastErrorAt: at }],
          blocked: null,
        },
      },
    });
    expect(cardOf(plugin("timeout"), "plugins")).toMatchObject({
      state: "error",
      values: { outcome: "timeout" },
      lastErrorAt: at.toISOString(),
    });
    expect(cardOf(plugin("empty"), "plugins").state).toBe("ready");
  });

  it("TravTrack not offered: only an admin gets the link to offer it", () => {
    const f = {
      ...readyFacts(),
      location: { ok: true as const, value: { travTrackHeld: false, locationSourceHeld: false } },
    };
    expect(cardOf(f, "travtrack")).toMatchObject({
      idleReason: "reason.travtrack.notOffered",
      fix: null,
    });
    expect(cardOf({ ...f, isAdmin: true }, "travtrack").fix).toBe("/settings/tt-bereit");
    expect(cardOf(f, "placeVisits").idleReason).toBe("reason.needsLocation");
    expect(cardOf(f, "journeys").idleReason).toBe("reason.needsTravtrack");
  });

  it("an open readiness check is the TravTrack card's reason, with the check's id", () => {
    const f = {
      ...readyFacts(),
      readiness: {
        ok: true as const,
        value: new Map([
          [
            "user.travtrackSilent" as const,
            { status: "needsAction" as const, count: null, failed: false },
          ],
        ]),
      },
    };
    expect(cardOf(f, "travtrack")).toMatchObject({
      state: "idle",
      idleReason: "reason.check",
      values: { checkId: "user.travtrackSilent" },
      fix: "/settings/tt-aufz",
    });
  });

  it("a readiness check that could not run makes TravTrack and place visits unknown, not ready", () => {
    const failed = { status: "unknown" as const, count: null, failed: true };
    const f = {
      ...readyFacts(),
      readiness: {
        ok: true as const,
        value: new Map([
          ["user.travtrackSilent" as const, failed],
          ["user.visitScanBacklog" as const, failed],
        ]),
      },
    };
    expect(cardOf(f, "travtrack")).toMatchObject({
      state: "unknown",
      idleReason: "reason.unreadable",
    });
    expect(cardOf(f, "placeVisits").state).toBe("unknown");
  });

  it("an unreadable business calendar is an error on trip suggestions, not silence", () => {
    const f = readyFacts();
    const failed = {
      ...f,
      workSetup: {
        ok: true as const,
        value: {
          calendarBusinessRule: true,
          plugin: false,
          calendarUnavailable: "readFailed" as const,
        },
      },
    };
    expect(cardOf(failed, "tripSuggestions").idleReason).toBe("error.tripsCalendar");
  });

  it("business with required evidence but no rule and no plugin, private off, names the missing evidence (R8)", () => {
    const base = readyFacts();
    if (!base.switches.ok) throw new Error("fixture");
    const f = {
      ...base,
      switches: {
        ok: true as const,
        value: {
          ...base.switches.value,
          tripPurposes: { ...base.switches.value.tripPurposes, private: { enabled: false } },
        },
      },
      workSetup: {
        ok: true as const,
        value: { calendarBusinessRule: false, plugin: false, calendarUnavailable: null },
      },
    };
    expect(cardOf(f, "tripSuggestions").idleReason).toBe("reason.trips.noEvidence");
  });

  it("documents are not reported attached from a paused or failing mailbox", () => {
    const f = readyFacts();
    const mail = f.mail.ok ? f.mail.value : null;
    const withSource = (over: Partial<NonNullable<typeof mail>["source"]>) => ({
      ...f,
      mail: { ok: true as const, value: { ...mail!, source: { ...mail!.source!, ...over } } },
    });
    expect(cardOf(withSource({ enabled: false }), "documents").idleReason).toBe("reason.paused");
    expect(cardOf(withSource({ lastError: "auth_failed" }), "documents").idleReason).toBe(
      "error.mail"
    );
    expect(cardOf(withSource({ authservId: "  " }), "documents").idleReason).toBe(
      "reason.documents.noAuthserv"
    );
  });

  it("both photo libraries switched off by the server: only an admin gets the catalogue link", () => {
    const f = {
      ...readyFacts(),
      photos: { ok: true as const, value: { connected: [], allBlocked: true, notLent: false } },
    };
    expect(cardOf(f, "photos")).toMatchObject({ idleReason: "reason.serviceOff", fix: null });
    expect(cardOf({ ...f, isAdmin: true }, "photos").fix).toBe("/settings/dienste");
  });

  it("the demo account's own-credential cards say demo; its trip suggestions do not", () => {
    const f = { ...readyFacts(), demo: true };
    expect(cardOf(f, "mail")).toMatchObject({
      state: "demo",
      idleReason: "reason.demo",
      fix: null,
    });
    expect(cardOf(f, "tripSuggestions").state).toBe("ready");
  });

  it("the setup facts count active sources only and treat an unread group as absent", () => {
    const f = readyFacts();
    expect(setupFactsOf(f)).toMatchObject({ calendarSources: 1, plugins: 1, mailConnected: true });
    expect(setupFactsOf({ ...f, calendar: { ok: false } }).calendarSources).toBe(0);
  });
});
