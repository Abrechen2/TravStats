import { describe, expect, it } from "vitest";
import { buildSourceCards, type CardId, type SourceCard, type SourcesFacts } from "../sourcesModel";
import {
  calendarSource,
  mailSource,
  mailStatus,
  plugin,
  readinessItem,
  readyFacts,
  service,
} from "./sourcesFixtures";

const cardOf = (facts: SourcesFacts, id: CardId): SourceCard =>
  buildSourceCards(facts).find((c) => c.id === id)!;

const withFacts = (patch: (f: SourcesFacts) => SourcesFacts): SourcesFacts => patch(readyFacts());

describe("Quellen & Automatik — every card has a state and says why", () => {
  it("a set-up account: every source, rule and outcome is ready or a note", () => {
    const cards = buildSourceCards(readyFacts());
    expect(cards.map((c) => c.column)).toEqual([
      ...Array(6).fill("sources"),
      ...Array(4).fill("rules"),
      ...Array(4).fill("outcomes"),
    ]);
    for (const c of cards) expect(["ready", "info"], c.id).toContain(c.state);
    // Only the sources carry the privacy line.
    expect(cards.filter((c) => c.privacy).map((c) => c.id)).toEqual([
      "calendar",
      "mail",
      "plugins",
      "travtrack",
      "photos",
      "chains",
    ]);
  });

  describe("calendar source", () => {
    it("ready: names how many sources are active", () => {
      expect(cardOf(readyFacts(), "calendar")).toMatchObject({
        state: "ready",
        line: { key: "sources:ready.calendar", values: { count: 1 } },
        fix: "/settings/quellen#ttCalendar",
      });
    });
    it("idle with reason: none set up, blocked by the server, all paused", () => {
      const none = withFacts((f) => ({
        ...f,
        calendar: { ok: true, value: { sources: [], blocked: null, geocodeLocations: false } },
      }));
      expect(cardOf(none, "calendar")).toMatchObject({
        state: "idle",
        line: { key: "sources:reason.calendar.none" },
      });
      const blocked = withFacts((f) => ({
        ...f,
        calendar: {
          ok: true,
          value: { sources: [calendarSource()], blocked: "service_off", geocodeLocations: false },
        },
      }));
      expect(cardOf(blocked, "calendar").line.key).toBe("sources:reason.serviceOff");
      const paused = withFacts((f) => ({
        ...f,
        calendar: {
          ok: true,
          value: {
            sources: [calendarSource({ enabled: false })],
            blocked: null,
            geocodeLocations: false,
          },
        },
      }));
      expect(cardOf(paused, "calendar").line.key).toBe("sources:reason.paused");
    });
    it("error: the last read's failure, in the calendar's own words", () => {
      const failed = withFacts((f) => ({
        ...f,
        calendar: {
          ok: true,
          value: {
            sources: [calendarSource({ lastStatus: "auth", lastErrorCode: null })],
            blocked: null,
            geocodeLocations: false,
          },
        },
      }));
      expect(cardOf(failed, "calendar")).toMatchObject({
        state: "error",
        line: { key: "suggestionSources:calendar.failure.kind.auth" },
      });
    });
    it("says when calendar locations wait for the geocoder's confirmation (switch on, host unconfirmed)", () => {
      const unconfirmed = withFacts((f) => ({
        ...f,
        calendar: {
          ok: true,
          value: {
            sources: [calendarSource()],
            blocked: null,
            geocodeLocations: true,
            geocode: {
              status: "needsConfirmation",
              blocked: null,
              disclosure: {
                serviceId: "calendarGeocoder",
                host: "nominatim.openstreetmap.org",
                provider: "nominatim",
                location: "cloud",
                fields: ["eventLocation"],
                pointCount: 0,
                privacyZonesApplied: null,
              },
            },
          },
        },
      }));
      expect(cardOf(unconfirmed, "calendar")).toMatchObject({
        state: "info",
        line: { key: "sources:ready.calendarGeocodeUnconfirmed", values: { count: 1 } },
      });
    });
    it("a failed read is unknown, never 'nothing set up'", () => {
      const unread = withFacts((f) => ({ ...f, calendar: { ok: false } }));
      expect(cardOf(unread, "calendar")).toMatchObject({
        state: "unknown",
        line: { key: "sources:reason.unreadable" },
      });
    });
  });

  describe("mail", () => {
    it("ready: the mailbox it reads", () => {
      expect(cardOf(readyFacts(), "mail")).toMatchObject({
        state: "ready",
        line: { key: "sources:ready.mailbox", values: { host: "imap.example.org" } },
      });
    });
    it("idle with reason: switched off by the server (no link the account cannot use)", () => {
      const off = withFacts((f) => ({
        ...f,
        mail: { ok: true, value: mailStatus({ off: "admin", source: null }) },
      }));
      expect(cardOf(off, "mail")).toMatchObject({
        state: "idle",
        line: { key: "sources:reason.mail.admin" },
        fix: null,
      });
    });
    it("error: the source's last error", () => {
      const failed = withFacts((f) => ({
        ...f,
        mail: {
          ok: true,
          value: mailStatus({ source: mailSource({ lastError: "auth_failed" }) }),
        },
      }));
      expect(cardOf(failed, "mail")).toMatchObject({
        state: "error",
        line: { key: "mailIntake:errors.auth_failed" },
      });
    });
  });

  describe("plugins", () => {
    it("idle with reason: none set up", () => {
      const none = withFacts((f) => ({
        ...f,
        plugins: { ok: true, value: { plugins: [], blocked: null } },
      }));
      expect(cardOf(none, "plugins").line.key).toBe("sources:reason.plugins.none");
      expect(cardOf(none, "pluginEvidence")).toMatchObject({
        state: "idle",
        line: { key: "sources:reason.needsPlugin" },
      });
    });
    it("error: a plugin whose last call failed", () => {
      const failed = withFacts((f) => ({
        ...f,
        plugins: {
          ok: true,
          value: { plugins: [plugin({ lastOutcome: "timeout" })], blocked: null },
        },
      }));
      expect(cardOf(failed, "plugins")).toMatchObject({
        state: "error",
        line: { key: "suggestionSources:plugins.failure.reason.timeout" },
      });
    });
  });

  describe("TravTrack", () => {
    it("idle: not offered by the server; only an admin gets the link to offer it", () => {
      const off = withFacts((f) => ({ ...f, travTrackHeld: false }));
      expect(cardOf(off, "travtrack")).toMatchObject({
        state: "idle",
        line: { key: "sources:reason.travtrack.notOffered" },
        fix: null,
      });
      expect(cardOf({ ...off, isAdmin: true }, "travtrack").fix).toBe("/settings/tt-bereit");
    });
    it("idle with the readiness check's own sentence and fix", () => {
      const silent = withFacts((f) => ({
        ...f,
        readiness: {
          ok: true,
          value: [readinessItem("user.travtrackSilent", "checks.userTravtrackSilent.title")],
        },
      }));
      expect(cardOf(silent, "travtrack")).toMatchObject({
        state: "idle",
        line: { key: "readiness:checks.userTravtrackSilent.title" },
        fix: "/settings/telefone",
      });
    });
  });

  it("an unread readiness answer makes TravTrack and place visits unknown, not active", () => {
    const unread = withFacts((f) => ({ ...f, readiness: { ok: false } }));
    expect(cardOf(unread, "travtrack").state).toBe("unknown");
    expect(cardOf(unread, "placeVisits").state).toBe("unknown");
  });

  it("documents are not reported attached from a paused, failing or switched-off mailbox", () => {
    const paused = withFacts((f) => ({
      ...f,
      mail: { ok: true, value: mailStatus({ source: mailSource({ enabled: false }) }) },
    }));
    expect(cardOf(paused, "documents")).toMatchObject({
      state: "idle",
      line: { key: "sources:reason.paused" },
    });
    const failing = withFacts((f) => ({
      ...f,
      mail: { ok: true, value: mailStatus({ source: mailSource({ lastError: "auth_failed" }) }) },
    }));
    expect(cardOf(failing, "documents").state).toBe("error");
    const off = withFacts((f) => ({
      ...f,
      mail: { ok: true, value: mailStatus({ off: "admin" }) },
    }));
    expect(cardOf(off, "documents")).toMatchObject({ state: "idle", fix: null });
  });

  describe("photos", () => {
    it("error: a connected library that failed its last test", () => {
      const failed = withFacts((f) => ({
        ...f,
        services: {
          ok: true,
          value: {
            ...(f.services.ok ? f.services.value : ({} as never)),
            connections: [service("immich", { lastTest: { at: "x", ok: false, reason: "auth" } })],
          },
        },
      }));
      expect(cardOf(failed, "photos")).toMatchObject({
        state: "error",
        line: { key: "sources:error.photos", values: { service: "Immich" } },
      });
    });
    it("idle: both libraries switched off by the server", () => {
      const off = withFacts((f) => ({
        ...f,
        services: {
          ok: true,
          value: {
            connections: [],
            ownKeys: [],
            aiConsents: [],
            instanceProvided: [],
            blocked: [
              { id: "immich", reason: "disabled" },
              { id: "photoprism", reason: "disabled" },
            ],
          },
        },
      }));
      expect(cardOf(off, "photos")).toMatchObject({
        state: "idle",
        line: { key: "sources:reason.serviceOff" },
      });
    });
  });

  describe("outcomes", () => {
    it("trip suggestions on with no kind chosen say so (spec G14)", () => {
      const none = withFacts((f) => ({
        ...f,
        switches: {
          ...f.switches,
          tripPurposes: {
            business: { enabled: false, requireEvidence: false },
            private: { enabled: false },
          },
        },
      }));
      expect(cardOf(none, "tripSuggestions")).toMatchObject({
        state: "idle",
        line: { key: "sources:reason.trips.noPurpose" },
      });
    });
    it("business with evidence but no calendar rule and no plugin names the missing evidence", () => {
      const bare = withFacts((f) => ({
        ...f,
        trips: { ok: true, value: { workSetup: { calendarBusinessRule: false, plugin: false } } },
      }));
      expect(cardOf(bare, "tripSuggestions")).toMatchObject({
        state: "idle",
        line: { key: "sources:reason.trips.noEvidence" },
        fix: "/settings/quellen#ttCalendar",
      });
    });
    it("an unreadable calendar is an error on the trip suggestions, not silence", () => {
      const failed = withFacts((f) => ({
        ...f,
        trips: {
          ok: true,
          value: {
            workSetup: {
              calendarBusinessRule: true,
              plugin: false,
              calendarUnavailable: "readFailed",
            },
          },
        },
      }));
      expect(cardOf(failed, "tripSuggestions").state).toBe("error");
    });
    it("documents wait for an authserv-id", () => {
      const noId = withFacts((f) => ({
        ...f,
        mail: { ok: true, value: mailStatus({ source: mailSource({ authservId: null }) }) },
      }));
      expect(cardOf(noId, "documents")).toMatchObject({
        state: "idle",
        line: { key: "sources:reason.documents.noAuthserv" },
      });
    });
    it("journey questions are off by default and say so", () => {
      const off = withFacts((f) => ({
        ...f,
        switches: { ...f.switches, journeySuggestions: false },
      }));
      expect(cardOf(off, "journeys")).toMatchObject({
        state: "idle",
        line: { key: "sources:reason.switchedOff" },
      });
    });
  });
});
