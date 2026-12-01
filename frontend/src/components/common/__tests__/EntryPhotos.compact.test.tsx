import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { EntryPhotos } from "../EntryPhotos";

const listEntryPhotos = vi.fn();
const removeEntryPhoto = vi.fn();
vi.mock("../../../lib/api/entryPhotos", () => ({
  listEntryPhotos: (...a: unknown[]) => listEntryPhotos(...a),
  getEntryPhotoSuggestions: vi.fn(),
  linkEntryPhotos: vi.fn(),
  removeEntryPhoto: (...a: unknown[]) => removeEntryPhoto(...a),
  removeAutoEntryPhotos: vi.fn(),
  clearEntryPhotoRefusals: vi.fn(),
}));

const link = (id: string, provider: string, takenAt: string | null, provenance = "auto") => ({
  id,
  url: `/f/${id}`,
  provider,
  assetId: id,
  provenance,
  takenAt,
  mimetype: "image/jpeg",
});
const PRISM = link("p1", "photoprism", "2026-10-01T10:00:00.000Z");
const IMMICH_TWIN = link("i1", "immich", "2026-10-01T10:00:01.000Z");
const IMMICH_OTHER = link("i2", "immich", "2026-10-01T12:00:00.000Z");

describe("EntryPhotos in a stay row (compact)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows no 'automatisch verknüpft' caption and no inline remove", async () => {
    listEntryPhotos.mockResolvedValue([PRISM]);
    render(<EntryPhotos kind="stay" entryId="s1" compact />);
    await screen.findByAltText("common:entryPhotos.alt");
    expect(screen.queryByText("common:entryPhotos.autoLabel")).toBeNull();
    expect(screen.queryByText("common:entryPhotos.manualLabel")).toBeNull();
    expect(screen.queryByText("common:entryPhotos.remove")).toBeNull();
    // and no second menu of its own
    expect(screen.queryByTestId("entry-photos-menu")).toBeNull();
  });

  it("shows one photo per picture: the PhotoPrism one when Immich has the same capture", async () => {
    listEntryPhotos.mockResolvedValue([IMMICH_TWIN, PRISM, IMMICH_OTHER]);
    render(<EntryPhotos kind="stay" entryId="s1" compact />);
    const imgs = await screen.findAllByAltText("common:entryPhotos.alt");
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual(["/f/p1", "/f/i2"]);
  });

  it("removes a photo in manage mode only, together with its hidden Immich twin", async () => {
    listEntryPhotos.mockResolvedValue([PRISM, IMMICH_TWIN]);
    removeEntryPhoto.mockResolvedValue(undefined);
    render(<EntryPhotos kind="stay" entryId="s1" compact managing />);
    await userEvent.click(await screen.findByText("common:entryPhotos.remove"));
    expect(removeEntryPhoto.mock.calls.map((c) => c[2]).sort()).toEqual(["i1", "p1"]);
  });
});
