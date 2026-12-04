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
import { overview, readyFacts } from "./sourcesFixtures";

/** A new account: nothing connected, trip suggestions on but no kind chosen (spec G14). */
function newAccount(): SourcesFacts {
  return readyFacts({
    overview: overview(
      {},
      {
        calendarSources: 0,
        calendarBusinessRule: false,
        mailConnected: false,
        mailboxWithoutAuthserv: false,
        plugins: 0,
        photosConnected: false,
      }
    ),
    switches: {
      trips: true,
      tripPurposes: {
        business: { enabled: false, requireEvidence: false },
        private: { enabled: false },
      },
      stays: true,
      journeySuggestions: false,
    },
  });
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
    const plan = planSetup(
      new Set(["mail"]),
      readyFacts({ overview: overview({}, { mailboxWithoutAuthserv: true }) })
    );
    expect(plan.steps.map((s) => s.id)).toEqual(["authserv"]);
  });

  it("the server's counts of ACTIVE sources decide: none active is missing", () => {
    const plan = planSetup(
      new Set(["calendar", "plugins", "photos"]),
      readyFacts({
        overview: overview({}, { calendarSources: 0, plugins: 0, photosConnected: false }),
      })
    );
    expect(plan.steps.map((s) => s.id)).toEqual(["calendarSource", "photoLibrary", "plugin"]);
  });

  it("track: an unpaired phone is the missing step, and only an admin may offer TravTrack", () => {
    const unpaired = planSetup(
      new Set(["track"]),
      readyFacts({ overview: overview({}, { phoneUnpaired: true }) })
    );
    expect(unpaired.steps.map((s) => [s.id, s.fix])).toEqual([["phone", "/settings/telefone"]]);
    const notOffered = planSetup(
      new Set(["track"]),
      readyFacts({ overview: overview({}, { travTrackHeld: false }) })
    );
    expect(notOffered.steps.map((s) => [s.id, s.fix])).toEqual([["travtrackOffer", null]]);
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
