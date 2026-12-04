import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, AxiosHeaders } from "axios";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import TourFromTrackDialog from "../TourFromTrackDialog";
import TourPickActions from "../TourPickActions";
import { useTourPickStore } from "../tourPickStore";
import { instantOfLocal } from "../tourSpanClock";
import { travTrackTourApi } from "../../../../lib/api/travtrackTour";

/** "Tour aus Track" as the user sees it: the pre-fill, the vehicle, two taps, failures as themselves. */

vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "de" },
  }),
}));
vi.mock("../../../../lib/api/travtrackTour", () => ({
  travTrackTourApi: { suggest: vi.fn(), create: vi.fn() },
}));

const suggest = vi.mocked(travTrackTourApi.suggest);
const create = vi.mocked(travTrackTourApi.create);
const K = "track:tourFromTrack";
const ZONE = "Europe/Berlin";
const LEAVE = Date.parse("2026-10-12T06:02:00Z"); // 08:02 in Berlin
const BACK = Date.parse("2026-10-12T08:20:00Z"); // 10:20

const failure = (status: number, data: object) =>
  new AxiosError(String(status), "ERR_BAD_REQUEST", undefined, undefined, {
    status,
    data,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
  });

const home = {
  zone: ZONE,
  span: { fromMs: LEAVE, untilMs: BACK },
  source: "home" as const,
  outings: [{ fromMs: LEAVE, untilMs: BACK, farthestKm: 18 }],
  home: true,
  privacyCut: true,
  vehicleHint: "motorcycle" as const,
  kind: "tour" as const,
};

function show(node: JSX.Element) {
  return render(
    <MemoryRouter initialEntries={["/track"]}>
      <Routes>
        <Route path="/track" element={node} />
        <Route path="/tours/:id" element={<p>tour page</p>} />
        <Route path="/roadtrips/:id" element={<p>roadtrip page</p>} />
      </Routes>
    </MemoryRouter>
  );
}

/** The field's wire value (`YYYY-MM-DDTHH:mm`), read off the day and the clock box of the shared DateField. */
const input = (label: string) => {
  const [day, clock] = Array.from(
    screen.getByText(label).closest("label")!.querySelectorAll("input")
  ) as HTMLInputElement[];
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(day.value);
  const date = m ? `${m[3]}-${m[2]}-${m[1]}` : day.value;
  return { value: clock.value ? `${date}T${clock.value}` : date === "" ? "" : date };
};

describe("TourFromTrackDialog", () => {
  beforeEach(() => {
    suggest.mockReset();
    create.mockReset();
    useTourPickStore.getState().clear();
  });

  it("pre-fills leaving home to coming back with motorcycle, says the privacy cut, and saves the span", async () => {
    suggest.mockResolvedValue(home);
    create.mockResolvedValue({
      route: { id: "r1", kind: "tour" },
      kind: "tour",
      legMode: "motorcycle",
    });
    show(
      <TourFromTrackDialog
        request={{ kind: "day", day: "2026-10-12" }}
        zone={ZONE}
        onClose={() => {}}
      />
    );
    await waitFor(() => expect(input(`${K}.start`).value).toBe("2026-10-12T08:02"));
    expect(input(`${K}.end`).value).toBe("2026-10-12T10:20");
    expect((screen.getByTestId("tour-from-track-vehicle") as HTMLSelectElement).value).toBe(
      "motorcycle"
    );
    expect(screen.getByTestId("tour-from-track-privacy").textContent).toBe(`${K}.privacyCut`);
    expect(screen.getByTestId("tour-from-track-source").textContent).toBe(`${K}.source.home`);
    expect(suggest).toHaveBeenCalledWith({ day: "2026-10-12" });

    await userEvent.click(screen.getByTestId("tour-from-track-save"));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ fromMs: LEAVE, untilMs: BACK, vehicle: "motorcycle" })
    );
    expect(await screen.findByText("tour page")).toBeTruthy();
  });

  it("saves an untouched suggestion in a DST fold as the instant it was", async () => {
    // 02:30 happens twice in Berlin on 25 Oct 2026; this is the first one (CEST).
    const fold = Date.parse("2026-10-25T00:30:00Z");
    const end = Date.parse("2026-10-25T05:00:00Z");
    suggest.mockResolvedValue({ ...home, span: { fromMs: fold, untilMs: end } });
    create.mockResolvedValue({ route: { id: "r3", kind: "tour" }, kind: "tour", legMode: null });
    show(
      <TourFromTrackDialog
        request={{ kind: "day", day: "2026-10-25" }}
        zone={ZONE}
        onClose={() => {}}
      />
    );
    await waitFor(() => expect(input(`${K}.start`).value).toBe("2026-10-25T02:30"));
    await userEvent.click(screen.getByTestId("tour-from-track-save"));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ fromMs: fold, untilMs: end }));
  });

  it("the vehicle is a free choice", async () => {
    suggest.mockResolvedValue({
      ...home,
      vehicleHint: null,
      source: "standstill",
      privacyCut: false,
    });
    create.mockResolvedValue({ route: { id: "r2", kind: "tour" }, kind: "tour", legMode: "cycle" });
    show(
      <TourFromTrackDialog
        request={{ kind: "day", day: "2026-10-12" }}
        zone={ZONE}
        onClose={() => {}}
      />
    );
    await waitFor(() => expect(input(`${K}.start`).value).not.toBe(""));
    const select = screen.getByTestId("tour-from-track-vehicle") as HTMLSelectElement;
    expect(select.value).toBe("car");
    expect(screen.queryByTestId("tour-from-track-privacy")).toBeNull();
    await userEvent.selectOptions(select, "bicycle");
    await userEvent.click(screen.getByTestId("tour-from-track-save"));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ vehicle: "bicycle" }));
  });

  it("says an overlapping ride as itself and stays open", async () => {
    suggest.mockResolvedValue(home);
    create.mockRejectedValue(
      failure(409, { code: "TOUR_FROM_TRACK_OVERLAP", routeId: "x", kind: "roadtrip" })
    );
    show(
      <TourFromTrackDialog
        request={{ kind: "day", day: "2026-10-12" }}
        zone={ZONE}
        onClose={() => {}}
      />
    );
    await waitFor(() => expect(input(`${K}.start`).value).not.toBe(""));
    await userEvent.click(screen.getByTestId("tour-from-track-save"));
    expect(await screen.findByText(`${K}.error.overlap`)).toBeTruthy();
    expect(screen.queryByText("tour page")).toBeNull();
  });

  it("'bis nach Hause' without a home keeps the start and says why the end is missing", async () => {
    suggest.mockRejectedValue(
      failure(422, { code: "TRAVTRACK_TOUR_SUGGEST_FAILED", reason: "noHome" })
    );
    show(
      <TourFromTrackDialog
        request={{ kind: "toHome", fromMs: LEAVE }}
        zone={ZONE}
        onClose={() => {}}
      />
    );
    expect(await screen.findByText(`${K}.error.noHome`)).toBeTruthy();
    expect(input(`${K}.start`).value).toBe("2026-10-12T08:02");
    expect(input(`${K}.end`).value).toBe("");
    expect((screen.getByTestId("tour-from-track-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("a span across a night says it becomes a roadtrip", async () => {
    suggest.mockResolvedValue({ ...home, vehicleHint: null });
    show(
      <TourFromTrackDialog
        request={{ kind: "span", span: { fromMs: LEAVE, untilMs: BACK + 86_400_000 } }}
        zone={ZONE}
        onClose={() => {}}
      />
    );
    expect(await screen.findByText(`${K}.becomesRoadtrip`)).toBeTruthy();
  });
});

describe("TourPickActions — first tap the start, second the end", () => {
  beforeEach(() => {
    suggest.mockReset();
    useTourPickStore.getState().clear();
  });

  it("sets the start on one card and opens the dialog with the span from another", async () => {
    suggest.mockResolvedValue({ ...home, vehicleHint: null });
    const first = show(<TourPickActions startMs={LEAVE} endMs={LEAVE - 60_000} zone={ZONE} />);
    await userEvent.click(screen.getByText(`${K}.pick.from`));
    expect(useTourPickStore.getState().startMs).toBe(LEAVE);
    first.unmount();

    show(<TourPickActions startMs={BACK + 3_600_000} endMs={BACK} zone={ZONE} />);
    expect(screen.getByRole("status").textContent).toContain("2026-10-12 08:02");
    await userEvent.click(screen.getByText(`${K}.pick.to`));
    await waitFor(() => expect(input(`${K}.end`).value).toBe("2026-10-12T10:20"));
    expect(input(`${K}.start`).value).toBe("2026-10-12T08:02");
    expect(useTourPickStore.getState().startMs).toBeNull();
  });

  it("a start can be discarded", async () => {
    show(<TourPickActions startMs={LEAVE} endMs={BACK} zone={ZONE} />);
    await userEvent.click(screen.getByText(`${K}.pick.from`));
    await userEvent.click(screen.getByText(`${K}.pick.discard`));
    expect(useTourPickStore.getState().startMs).toBeNull();
  });
});

describe("tourSpanClock", () => {
  it("reads a wall clock on the profile zone, and refuses one a DST gap skips", () => {
    expect(instantOfLocal("2026-10-12T08:02", ZONE)).toBe(LEAVE);
    expect(instantOfLocal("2026-03-29T02:30", ZONE)).toBeNull();
    expect(instantOfLocal("08:02", ZONE)).toBeNull();
  });
});
