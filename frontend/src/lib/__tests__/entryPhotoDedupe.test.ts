import { describe, it, expect } from "vitest";
import { dedupeEntryPhotos } from "../entryPhotoDedupe";
import type { EntryPhotoLink } from "../api/entryPhotos";

const l = (
  id: string,
  provider: "immich" | "photoprism",
  takenAt: string | null
): EntryPhotoLink => ({
  id,
  url: "",
  provider,
  assetId: id,
  provenance: "auto",
  takenAt,
  mimetype: "image/jpeg",
});

describe("dedupeEntryPhotos", () => {
  it("drops the Immich link of a picture PhotoPrism also has, never the PhotoPrism one", () => {
    const out = dedupeEntryPhotos([
      l("i", "immich", "2026-10-01T10:00:01.500Z"),
      l("p", "photoprism", "2026-10-01T10:00:00.000Z"),
    ]);
    expect(out.map((x) => x.id)).toEqual(["p"]);
  });
  it("keeps Immich photos taken at another time, and ones with no capture time", () => {
    const out = dedupeEntryPhotos([
      l("i1", "immich", "2026-10-01T10:05:00.000Z"),
      l("i2", "immich", null),
      l("p", "photoprism", "2026-10-01T10:00:00.000Z"),
    ]);
    expect(out.map((x) => x.id)).toEqual(["i1", "i2", "p"]);
  });
});
