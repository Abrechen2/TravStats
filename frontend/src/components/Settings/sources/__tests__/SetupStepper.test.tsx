import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { settingsApi } from "../../../../lib/api";
import type { UserSettings } from "../../../../lib/api/types";
import { calendarSourcesApi } from "../../../../lib/api/calendarSources";
import { externalServicesApi } from "../../../../lib/api/externalServices";
import { mailIntakeApi } from "../../../../lib/api/mailIntake";
import { suggestionPluginsApi } from "../../../../lib/api/suggestionPlugins";
import { useSuggestionSwitchesStore } from "../../../../store/suggestionSwitchesStore";
import SetupStepper from "../SetupStepper";
import { planSetup } from "../setupPlan";
import type { SourcesFacts } from "../sourcesModel";
import { calendarSource, plugin, readyFacts, service } from "./sourcesFixtures";

/** A new account: nothing connected, trip suggestions on but no kind chosen (spec G14). */
function newAccount(): SourcesFacts {
  const f = readyFacts();
  return {
    ...f,
    calendar: { ok: true, value: { sources: [], blocked: null, geocodeLocations: false } },
    calendarRules: { ok: true, value: 0 },
    mail: {
      ok: true,
      value: { ...(f.mail.ok ? f.mail.value : ({} as never)), source: null, address: null },
    },
    plugins: { ok: true, value: { plugins: [], blocked: null } },
    services: {
      ok: true,
      value: { connections: [], ownKeys: [], aiConsents: [], instanceProvided: [], blocked: [] },
    },
    trips: { ok: true, value: { workSetup: { calendarBusinessRule: false, plugin: false } } },
    switches: {
      trips: true,
      tripPurposes: {
        business: { enabled: false, requireEvidence: false },
        private: { enabled: false },
      },
      stays: true,
      journeySuggestions: false,
    },
  };
}

describe("planSetup", () => {
  it("calendar: business trips on with evidence, and the source and the rule as missing steps", () => {
    const plan = planSetup(new Set(["calendar"]), newAccount());
    expect(plan.switches).toEqual([
      {
        key: "tripPurposes",
        value: { business: { enabled: true, requireEvidence: true }, private: { enabled: false } },
      },
    ]);
    expect(plan.steps.map((s) => s.id)).toEqual(["calendarSource", "calendarBusinessRule"]);
  });

  it("mail and photos alone switch private trips on and point to the mailbox and the library", () => {
    const plan = planSetup(new Set(["mail", "photos"]), newAccount());
    expect(plan.switches).toEqual([
      {
        key: "tripPurposes",
        value: { business: { enabled: false, requireEvidence: false }, private: { enabled: true } },
      },
    ]);
    expect(plan.steps.map((s) => s.id)).toEqual(["mailbox", "photoLibrary"]);
  });

  it("a mailbox without an authserv-id is the missing step for mail", () => {
    const f = readyFacts();
    const mail = f.mail.ok ? f.mail.value : null;
    const plan = planSetup(new Set(["mail"]), {
      ...f,
      mail: { ok: true, value: { ...mail!, source: { ...mail!.source!, authservId: null } } },
    });
    expect(plan.steps.map((s) => s.id)).toEqual(["authserv"]);
  });

  it("a paused calendar, a paused plugin and a switched-off library still count as missing", () => {
    const f = readyFacts();
    const plan = planSetup(new Set(["calendar", "plugins", "photos"]), {
      ...f,
      calendar: {
        ok: true,
        value: {
          sources: [calendarSource({ enabled: false })],
          blocked: null,
          geocodeLocations: false,
        },
      },
      plugins: { ok: true, value: { plugins: [plugin({ enabled: false })], blocked: null } },
      services: {
        ok: true,
        value: {
          connections: [service("immich", { accountDisabled: true })],
          ownKeys: [],
          aiConsents: [],
          instanceProvided: [],
          blocked: [],
        },
      },
    });
    expect(plan.steps.map((s) => s.id)).toEqual(["calendarSource", "photoLibrary", "plugin"]);
  });

  it("nothing chosen changes nothing", () => {
    expect(planSetup(new Set(), newAccount())).toEqual({ switches: [], steps: [] });
  });
});

describe("SetupStepper", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useSuggestionSwitchesStore.setState(newAccount().switches);
  });
  afterEach(cleanup);

  it("does not connect or enable any external service, even with every source chosen", async () => {
    const update = vi.spyOn(settingsApi, "update").mockResolvedValue({} as UserSettings);
    const external = [
      vi.spyOn(calendarSourcesApi, "add"),
      vi.spyOn(calendarSourcesApi, "update"),
      vi.spyOn(mailIntakeApi, "saveSource"),
      vi.spyOn(suggestionPluginsApi, "add"),
      vi.spyOn(externalServicesApi, "accountUpdate"),
    ];
    const applied = vi.fn();
    render(
      <MemoryRouter>
        <SetupStepper open facts={newAccount()} onClose={() => undefined} onApplied={applied} />
      </MemoryRouter>
    );
    for (const choice of ["calendar", "mail", "photos", "track", "plugins"])
      await userEvent.click(screen.getByRole("button", { name: `sources:setup.choice.${choice}` }));
    await userEvent.click(screen.getByRole("button", { name: "sources:setup.next" }));
    expect(screen.getByText("sources:setup.consentNote")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "sources:setup.apply" }));

    expect(await screen.findByText("sources:setup.done")).toBeInTheDocument();
    expect(applied).toHaveBeenCalled();
    for (const spy of external) expect(spy).not.toHaveBeenCalled();
    // Only the account's own trip-suggestion switch was written.
    expect(update.mock.calls.map(([payload]) => Object.keys(payload))).toEqual([
      ["tripSuggestions"],
    ]);
    // The connections stay steps the user takes on their own pages.
    expect(screen.getAllByTestId("setup-step").map((s) => s.textContent)).toEqual([
      "sources:setup.step.calendarSource",
      "sources:setup.step.calendarBusinessRule",
      "sources:setup.step.mailbox",
      "sources:setup.step.photoLibrary",
      "sources:setup.step.journeys",
      "sources:setup.step.plugin",
    ]);
  });

  it("a refused save stays visible and does not report done", async () => {
    vi.spyOn(settingsApi, "update").mockRejectedValue(new Error("500"));
    const applied = vi.fn();
    render(
      <MemoryRouter>
        <SetupStepper open facts={newAccount()} onClose={() => undefined} onApplied={applied} />
      </MemoryRouter>
    );
    await userEvent.click(screen.getByRole("button", { name: "sources:setup.choice.calendar" }));
    await userEvent.click(screen.getByRole("button", { name: "sources:setup.next" }));
    await userEvent.click(screen.getByRole("button", { name: "sources:setup.apply" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("sources:setup.failed");
    expect(applied).not.toHaveBeenCalled();
  });
});
