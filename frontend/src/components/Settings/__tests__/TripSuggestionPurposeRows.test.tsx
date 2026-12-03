import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserSettings } from "../../../lib/api/types";
import { settingsApi } from "../../../lib/api";
import { tripSuggestionsApi } from "../../../lib/api/tripSuggestions";
import TripSuggestionPurposeRows from "../TripSuggestionPurposeRows";
import { useSuggestionSwitchesStore } from "../../../store/suggestionSwitchesStore";
import { resetWriteQueue } from "../../ui/settings/writeQueue";
import type { TripSuggestionList } from "../../../types/tripSuggestion";

/**
 * Trip suggestions by purpose (spec 2026-12-01): the business and private
 * switches write the whole purposes object, the evidence row shows only while
 * business is on, and the rows say what is hidden and what is missing.
 */
vi.mock("../../../lib/api/tripSuggestions", () => ({
  tripSuggestionsApi: { list: vi.fn() },
}));

const OFF = { business: { enabled: false, requireEvidence: false }, private: { enabled: false } };
const status = (over: Partial<TripSuggestionList> = {}): TripSuggestionList => ({
  suggestions: [],
  total: 0,
  home: "history",
  truncated: false,
  hidden: { business: 0, private: 0, noEvidence: 0 },
  workSetup: { calendarBusinessRule: true, plugin: false },
  ...over,
});

const renderIt = async () => {
  await act(async () => {
    render(<TripSuggestionPurposeRows />);
  });
};
const sw = (key: string) => screen.getByRole("switch", { name: `settingsRows:trips.${key}.t` });

describe("TripSuggestionPurposeRows", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(tripSuggestionsApi.list).mockResolvedValue(status());
    useSuggestionSwitchesStore.setState({ trips: true, tripPurposes: OFF });
  });
  afterEach(() => {
    cleanup();
    act(() => resetWriteQueue());
  });

  it("a new account: both purposes off, no evidence row", async () => {
    await renderIt();
    expect(sw("dienst")).not.toBeChecked();
    expect(sw("privat")).not.toBeChecked();
    expect(screen.queryByRole("switch", { name: "settingsRows:trips.beleg.t" })).toBeNull();
  });

  it("turning business on sends the whole purposes object", async () => {
    const update = vi.spyOn(settingsApi, "update").mockResolvedValue({} as UserSettings);
    await renderIt();
    await userEvent.click(sw("dienst"));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        tripSuggestions: {
          purposes: {
            business: { enabled: true, requireEvidence: false },
            private: { enabled: false },
          },
        },
      })
    );
    await waitFor(() =>
      expect(useSuggestionSwitchesStore.getState().tripPurposes.business.enabled).toBe(true)
    );
    expect(sw("beleg")).not.toBeChecked();
  });

  it("names the missing work setup on the business row", async () => {
    vi.mocked(tripSuggestionsApi.list).mockResolvedValue(
      status({ workSetup: { calendarBusinessRule: false, plugin: false } })
    );
    await renderIt();
    expect(await screen.findByText("settingsRows:trips.dienst.missing")).toBeInTheDocument();
  });

  it("says how many cards the switches hide", async () => {
    useSuggestionSwitchesStore.setState({
      tripPurposes: {
        business: { enabled: true, requireEvidence: true },
        private: { enabled: false },
      },
    });
    vi.mocked(tripSuggestionsApi.list).mockResolvedValue(
      status({ hidden: { business: 0, private: 2, noEvidence: 3 } })
    );
    await renderIt();
    expect(await screen.findByText("settingsRows:trips.beleg.hidden")).toBeInTheDocument();
    expect(screen.getByText("settingsRows:trips.privat.hidden")).toBeInTheDocument();
  });

  it("an unreadable calendar is said as a visible line, not only logged", async () => {
    vi.mocked(tripSuggestionsApi.list).mockResolvedValue(
      status({
        workSetup: { calendarBusinessRule: true, plugin: false, calendarUnavailable: "readFailed" },
      })
    );
    await renderIt();
    expect(await screen.findByText("settingsRows:trips.dienst.calendarFailed")).toBeInTheDocument();
  });

  it("a failed status read is said, not hidden", async () => {
    vi.mocked(tripSuggestionsApi.list).mockRejectedValue(new Error("Network Error"));
    await renderIt();
    expect(await screen.findByText("settingsRows:trips.dienst.statusFailed")).toBeInTheDocument();
  });
});
