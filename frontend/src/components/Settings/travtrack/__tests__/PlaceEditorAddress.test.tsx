import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o ? `${k}${JSON.stringify(o)}` : k),
    i18n: { language: "de" },
  }),
}));

import PlaceEditor from "../PlaceEditor";
import { travTrackPlacesApi } from "../../../../lib/api/travtrackPlaces";

/**
 * Feste Orte by address (spec 2026-11-29-time-at-places): the editor asks the
 * server's geocoder, makes the user pick when the answer is ambiguous, and says
 * so when the geocoder is down instead of "nothing found".
 */

const BERLIN = {
  address: "Hauptstraße 1, Berlin",
  lat: 52.52,
  lon: 13.4,
  zone: "Europe/Berlin",
  externalRef: "osm:node/1",
};
const HAMBURG = {
  address: "Hauptstraße 1, Hamburg",
  lat: 53.55,
  lon: 9.99,
  zone: "Europe/Berlin",
  externalRef: "osm:node/2",
};

const onSave = vi.fn();
const show = () =>
  render(
    <PlaceEditor
      place={null}
      busy={false}
      error={null}
      onSave={onSave}
      onCancel={() => {}}
      onRetry={() => {}}
    />
  );

async function search(text: string) {
  await userEvent.type(screen.getByLabelText("settings:tt.places.editor.name"), "Kunde Huber");
  await userEvent.type(screen.getByLabelText("settings:tt.places.address.label"), text);
  await userEvent.click(screen.getByRole("button", { name: "settings:tt.places.address.search" }));
}

beforeEach(() => {
  vi.restoreAllMocks();
  onSave.mockReset();
});
afterEach(cleanup);

describe("PlaceEditor — address", () => {
  it("an ambiguous address asks the user to pick, and the pick is what is saved", async () => {
    vi.spyOn(travTrackPlacesApi, "geocode").mockResolvedValue({
      status: "ambiguous",
      candidates: [BERLIN, HAMBURG],
    });
    show();
    await userEvent.selectOptions(
      screen.getByLabelText("settings:tt.places.editor.kind"),
      "customer"
    );
    await search("Hauptstraße 1");
    const save = screen.getByRole("button", { name: "settings:tt.places.editor.save" });
    expect(save).toBeDisabled();
    await userEvent.click(await screen.findByLabelText(HAMBURG.address));
    await userEvent.click(save);
    expect(onSave).toHaveBeenCalledWith({
      home: false,
      input: expect.objectContaining({
        name: "Kunde Huber",
        kind: "custom",
        category: "customer",
        address: HAMBURG.address,
        externalRef: "osm:node/2",
        lat: 53.55,
        lon: 9.99,
        radiusM: 75,
      }),
    });
  });

  it("one hit is taken at once", async () => {
    vi.spyOn(travTrackPlacesApi, "geocode").mockResolvedValue({
      status: "single",
      candidates: [BERLIN],
    });
    show();
    await search("Hauptstraße 1, Berlin");
    expect(await screen.findByTestId("tt-place-address-picked")).toHaveTextContent(BERLIN.address);
    expect(screen.getByRole("button", { name: "settings:tt.places.editor.save" })).toBeEnabled();
  });

  it("a failed geocoder says the search is unavailable, never 'nothing found'", async () => {
    vi.spyOn(travTrackPlacesApi, "geocode").mockResolvedValue({
      status: "unavailable",
      candidates: [],
    });
    show();
    await search("Hauptstraße 1");
    expect(await screen.findByText("settings:tt.places.address.unavailable")).toBeInTheDocument();
    expect(screen.queryByText("settings:tt.places.address.none")).toBeNull();
  });

  it("nothing found is its own message", async () => {
    vi.spyOn(travTrackPlacesApi, "geocode").mockResolvedValue({ status: "none", candidates: [] });
    show();
    await search("xyzzy");
    await waitFor(() =>
      expect(screen.getByText("settings:tt.places.address.none")).toBeInTheDocument()
    );
  });

  it("validity dates in the wrong order block the save", async () => {
    vi.spyOn(travTrackPlacesApi, "geocode").mockResolvedValue({
      status: "single",
      candidates: [BERLIN],
    });
    show();
    await search("Hauptstraße 1, Berlin");
    await screen.findByTestId("tt-place-address-picked");
    await userEvent.type(
      screen.getByLabelText("settings:tt.places.editor.validFrom"),
      "2026-05-01"
    );
    await userEvent.type(
      screen.getByLabelText("settings:tt.places.editor.validUntil"),
      "2026-04-01"
    );
    expect(screen.getByRole("button", { name: "settings:tt.places.editor.save" })).toBeDisabled();
  });
});
