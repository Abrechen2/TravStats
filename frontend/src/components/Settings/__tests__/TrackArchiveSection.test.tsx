import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render as plainRender, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactElement } from "react";

import TrackArchiveSection from "../TrackArchiveSection";

const render = (ui: ReactElement) => plainRender(<MemoryRouter>{ui}</MemoryRouter>);

const mockToursVisible = vi.fn(() => true);
const importFiles = vi.fn();
const downloadAll = vi.fn();
const downloadBlob = vi.fn();

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o ? `${k} ${JSON.stringify(o)}` : k),
  }),
}));
vi.mock("../../../hooks/useToursVisible", () => ({
  useToursVisible: () => mockToursVisible(),
}));
vi.mock("../../../lib/export", () => ({
  downloadBlob: (...a: unknown[]) => downloadBlob(...a),
}));
vi.mock("../../../lib/api/trackArchive", async (orig) => {
  const real = await orig<typeof import("../../../lib/api/trackArchive")>();
  return {
    ...real,
    trackArchiveApi: {
      importFiles: (...a: unknown[]) => importFiles(...a),
      downloadAll: () => downloadAll(),
      downloadTrack: vi.fn(),
    },
  };
});

const PREVIEW = {
  dryRun: true,
  files: [
    { file: "a.gpx", action: "createTour", tourId: null, tourName: "Preikestolen" },
    { file: "b.gpx", action: "duplicate", tourId: "t1", tourName: "Trolltunga" },
    {
      file: "c.gpx",
      action: "error",
      tourId: null,
      tourName: "Fjorde",
      message: "roadtripNotFound",
    },
  ],
};

function choose(files: File[]) {
  fireEvent.change(screen.getByLabelText("roadtrips:trackArchive.choose"), {
    target: { files },
  });
}

describe("TrackArchiveSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockToursVisible.mockReturnValue(true);
  });

  it("stays as locked rows with the reason and the jump while tours are off", () => {
    mockToursVisible.mockReturnValue(false);
    render(<TrackArchiveSection />);
    expect(screen.getAllByText("settings:blocks.dep.toursOff.reason")).toHaveLength(2);
    expect(screen.getByText("settingsRows:data.gpxzip.btn")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /settingsRows:data.gpxzip.btn/ })).toBeDisabled();
    expect(screen.getByLabelText("roadtrips:trackArchive.choose")).toBeDisabled();
  });

  it("previews first, writes nothing, and applies exactly the files it previewed", async () => {
    importFiles.mockResolvedValueOnce(PREVIEW).mockResolvedValueOnce({ ...PREVIEW, dryRun: false });
    render(<TrackArchiveSection />);
    const file = new File(["<gpx/>"], "archiv.zip");
    choose([file]);

    await screen.findByText("roadtrips:trackArchive.preview");
    expect(importFiles).toHaveBeenCalledWith([file], true, { vehicle: null, choices: {} });
    // Why a file cannot land is said per file, not folded into a count.
    expect(screen.getByText(/roadtrips:trackArchive.errors.roadtripNotFound/)).toBeInTheDocument();

    // Only the one file that would be written counts toward the button.
    fireEvent.click(screen.getByText('roadtrips:trackArchive.apply {"count":1}'));
    await screen.findByText("roadtrips:trackArchive.applied");
    expect(importFiles).toHaveBeenLastCalledWith([file], false, { vehicle: null, choices: {} });
  });

  it("asks the day and vehicle of a GPX without times, preselects Motorrad from its app, and sends the choices", async () => {
    const untimed = {
      file: "tour.gpx",
      action: "error",
      tourId: null,
      tourName: null,
      message: "dateRequired",
      sourceApp: "Kurviger",
      suggestedVehicle: "motorcycle",
      untimed: { date: null, startTime: null, dateSource: null },
    };
    importFiles
      .mockResolvedValueOnce({ dryRun: true, files: [untimed] })
      // second preview, with the defaults: the file's modification day is taken and marked as the user's
      .mockResolvedValueOnce({
        dryRun: true,
        files: [
          {
            ...untimed,
            action: "createTour",
            message: undefined,
            vehicle: "motorcycle",
            untimed: { date: "2026-05-17", startTime: null, dateSource: "user" },
          },
        ],
      })
      .mockResolvedValue({ dryRun: false, files: [] });
    render(<TrackArchiveSection />);
    const file = new File(["<gpx/>"], "tour.gpx", {
      lastModified: Date.UTC(2026, 4, 17, 12),
    });
    choose([file]);

    await screen.findByText("roadtrips:trackArchive.dateSource.user");
    expect(importFiles).toHaveBeenNthCalledWith(2, [file], true, {
      vehicle: null,
      choices: { "tour.gpx": { vehicle: "motorcycle", date: "2026-05-17" } },
    });
    expect((screen.getByLabelText(/dateLabel/) as HTMLInputElement).value).toBe("17.05.2026");
    expect((screen.getByLabelText(/vehicleFileLabel/) as HTMLSelectElement).value).toBe(
      "motorcycle"
    );

    fireEvent.click(screen.getByText('roadtrips:trackArchive.apply {"count":1}'));
    await waitFor(() =>
      expect(importFiles).toHaveBeenLastCalledWith([file], false, {
        vehicle: null,
        choices: { "tour.gpx": { vehicle: "motorcycle", date: "2026-05-17" } },
      })
    );
  });

  it("offers nothing to apply when every file is already there", async () => {
    importFiles.mockResolvedValueOnce({ dryRun: true, files: [PREVIEW.files[1]] });
    render(<TrackArchiveSection />);
    choose([new File(["<gpx/>"], "b.gpx")]);
    const apply = await screen.findByText('roadtrips:trackArchive.apply {"count":0}');
    expect(apply).toBeDisabled();
  });

  it("names the limit when the server refuses an archive as too large", async () => {
    const { TrackArchiveTooLarge } = await import("../../../lib/api/trackArchive");
    importFiles.mockRejectedValueOnce(new TrackArchiveTooLarge());
    render(<TrackArchiveSection />);
    choose([new File(["x"], "bomb.zip")]);
    expect(await screen.findByText("roadtrips:trackArchive.tooLarge")).toBeInTheDocument();
  });

  it.each(["damaged", "tooMany", "rateLimited"] as const)(
    "names why the import was refused: %s (forgejo#460)",
    async (kind) => {
      const { TrackArchiveRefused } = await import("../../../lib/api/trackArchive");
      importFiles.mockRejectedValueOnce(new TrackArchiveRefused(kind));
      render(<TrackArchiveSection />);
      choose([new File(["x"], "a.zip")]);
      expect(await screen.findByText(`roadtrips:trackArchive.${kind}`)).toBeInTheDocument();
    }
  );

  it("keeps the refusal when the second preview fails, offering nothing to apply (forgejo#460)", async () => {
    const { TrackArchiveRefused } = await import("../../../lib/api/trackArchive");
    importFiles
      .mockResolvedValueOnce({
        dryRun: true,
        files: [
          {
            file: "a.gpx",
            action: "createTour",
            tourId: null,
            tourName: "Runde",
            suggestedVehicle: "motorcycle",
          },
        ],
      })
      .mockRejectedValueOnce(new TrackArchiveRefused("rateLimited"));
    render(<TrackArchiveSection />);
    choose([new File(["<gpx/>"], "a.gpx")]);
    expect(await screen.findByText("roadtrips:trackArchive.rateLimited")).toBeInTheDocument();
    expect(screen.queryByText(/trackArchive\.apply/)).not.toBeInTheDocument();
  });

  it("saves the ZIP under the name the server gave it", async () => {
    const blob = new Blob(["zip"]);
    downloadAll.mockResolvedValueOnce({
      blob,
      filename: "travstats-aufzeichnungen-2026-09-25.zip",
    });
    render(<TrackArchiveSection />);
    fireEvent.click(screen.getByText("settingsRows:data.gpxzip.btn"));
    await waitFor(() =>
      expect(downloadBlob).toHaveBeenCalledWith(blob, "travstats-aufzeichnungen-2026-09-25.zip")
    );
  });
});
