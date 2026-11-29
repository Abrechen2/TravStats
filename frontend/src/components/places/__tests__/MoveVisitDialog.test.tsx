import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MoveVisitDialog } from "../MoveVisitDialog";
import { listPlaces, updateVisit } from "../../../lib/api/places";
import { visitAt } from "./visitFixtures";

vi.mock("../../../lib/api/places", () => ({ listPlaces: vi.fn(), updateVisit: vi.fn() }));

const place = (id: string, name: string) =>
  ({ id, name, city: "Dubai", lat: 25.19, lon: 55.27 }) as never;

describe("MoveVisitDialog (rc.52: a visit moves to another place)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listPlaces).mockResolvedValue([
      place("p1", "Dubai Fountain"),
      place("p2", "Dubai Fountain / Burj Lake"),
    ]);
  });

  it("moves the visit by sending only the new placeId", async () => {
    vi.mocked(updateVisit).mockResolvedValue(visitAt("v1", null, { placeId: "p2" }));
    const onMoved = vi.fn();
    render(
      <MoveVisitDialog
        visit={visitAt("v1", null)}
        near={{ lat: 25.19, lon: 55.27 }}
        onClose={() => {}}
        onMoved={onMoved}
      />
    );
    fireEvent.click(await screen.findByText("Dubai Fountain / Burj Lake"));
    await waitFor(() => expect(onMoved).toHaveBeenCalled());
    expect(updateVisit).toHaveBeenCalledWith("v1", { placeId: "p2" });
  });

  it("says so when the move fails, and stays open", async () => {
    vi.mocked(updateVisit).mockRejectedValue(new Error("boom"));
    const onMoved = vi.fn();
    render(
      <MoveVisitDialog
        visit={visitAt("v1", null)}
        near={{ lat: null, lon: null }}
        onClose={() => {}}
        onMoved={onMoved}
      />
    );
    fireEvent.click(await screen.findByText("Dubai Fountain / Burj Lake"));
    expect(await screen.findByTestId("move-visit-error")).toBeTruthy();
    expect(onMoved).not.toHaveBeenCalled();
  });
});
