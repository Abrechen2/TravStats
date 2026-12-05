import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const summarize = vi.fn();
vi.mock("../../../lib/api", () => ({
  tripsApi: { summarize: (...args: unknown[]) => summarize(...args) },
}));

const llm = vi.hoisted(() => ({ current: true as boolean | "disabled" | null }));
vi.mock("../../../hooks/useHasLlm", () => ({ useHasLlm: () => llm.current }));
const demo = vi.hoisted(() => ({ shared: false }));
vi.mock("../../../hooks/useIsDemoAccount", () => ({ useIsDemoAccount: () => demo.shared }));
const travTrack = vi.hoisted(() => ({ on: false }));
vi.mock("../../../hooks/useTravTrackVisible", () => ({ useTravTrackVisible: () => travTrack.on }));
const addToast = vi.fn();
vi.mock("../../../store/pageErrorStore", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportPageError: (message: string, tone = "error") => addToast(tone, message),
}));
vi.mock("../../../store/toastStore", () => ({
  useToastStore: (sel: (s: { addToast: typeof addToast }) => unknown) => sel({ addToast }),
}));
vi.mock("../../../lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

const sharingApiMock = vi.hoisted(() => ({
  groupId: null as string | null,
  loadFailed: false,
  leaveGroup: vi.fn(),
  resyncTrip: vi.fn(),
}));
// The hook's own load is network; its two actions are what the menu is tested against.
vi.mock("../../sharing/useTripLink", () => ({
  useTripLink: () => ({
    groupId: sharingApiMock.groupId,
    loadFailed: sharingApiMock.loadFailed,
    busy: false,
    resync: () => sharingApiMock.resyncTrip(),
    unlink: async () => {
      await sharingApiMock.leaveGroup("t1");
      return true;
    },
  }),
}));
vi.mock("../../../hooks/useDocumentCount", () => ({ useDocumentCount: () => 3 }));
vi.mock("../../provenance/RememberedEditor", () => ({
  default: () => <div>remembered-editor</div>,
}));
vi.mock("../../purpose/TripPurposeAction", () => ({
  default: () => <div>purpose-action</div>,
}));

const pick = vi.fn();
vi.mock("../../sharing/useTripShareDialogs", () => ({
  SHARE_ITEMS: ["companions", "link", "route"],
  useTripShareDialogs: () => ({ pick, loading: false, node: null }),
}));
const block = vi.hoisted(() => ({ reason: null as string | null }));
vi.mock("../../sharing/useRemoteShareBlock", () => ({ useRemoteShareBlock: () => block.reason }));
vi.mock("../../sharing/TripPeopleSection", () => ({
  default: ({ bare }: { bare?: boolean }) => <div>people-section {bare ? "bare" : ""}</div>,
}));
vi.mock("../TripExportModal", () => ({
  TripExportModal: () => <div>export-dialog</div>,
}));

import TripMoreMenu from "../TripMoreMenu";
import type { Trip } from "../../../types";

const trip = {
  id: "t1",
  name: "Köln",
  summary: null,
  status: "in_progress",
  companions: ["Anna"],
} as unknown as Trip;

function renderMenu(overrides: Partial<Trip> = {}, extra: { onDelete?: () => void } = {}) {
  const onDelete = extra.onDelete ?? vi.fn();
  const onChanged = vi.fn();
  render(
    <TripMoreMenu
      trip={{ ...trip, ...overrides } as Trip}
      language="de"
      onDelete={onDelete}
      onChanged={onChanged}
    />
  );
  return { onDelete, onChanged };
}

const PROVENANCE = "trips:menu.provenancetrips:menu.provenanceHint";
const PURPOSE = "trips:menu.purposetrips:menu.purposeHint";
const open = () => fireEvent.click(screen.getByTestId("trip-more-menu"));
const entry = (name: string) => screen.queryByRole("menuitem", { name });

describe("TripMoreMenu — the rare actions behind one Mehr button", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    block.reason = null;
    llm.current = true;
    demo.shared = false;
    travTrack.on = false;
  });

  it("holds sharing, the cover suggestion, export and the AI summary, with delete last", () => {
    renderMenu();
    open();
    const labels = screen.getAllByRole("menuitem").map((el) => el.textContent);
    expect(labels).toEqual([
      "sharing:menu.share",
      "trips:export.button",
      "trips:menu.summaryNone",
      "changeHistory:menu",
      PROVENANCE,
      PURPOSE,
      "common:buttons.delete",
    ]);
  });

  it("closes the menu on Escape and hands focus back to the trigger", () => {
    renderMenu();
    open();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("trip-more-menu"));
  });

  it("moves between entries with the arrow keys", () => {
    renderMenu();
    open();
    const items = screen.getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[items.length - 1]);
  });

  it("has ONE Teilen entry that opens a dialog with a people and a public-link section", () => {
    renderMenu();
    open();
    const labels = screen.getAllByRole("menuitem").map((el) => el.textContent);
    expect(labels.filter((l) => l?.startsWith("sharing:menu"))).toEqual(["sharing:menu.share"]);
    fireEvent.click(entry("sharing:menu.share")!);
    expect(screen.queryByRole("menu")).toBeNull();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "sharing:tripShare.people" })).toBeTruthy();
    expect(within(dialog).getByRole("heading", { name: "sharing:menu.link" })).toBeTruthy();
    expect(within(dialog).getByText("people-section bare")).toBeInTheDocument();
  });

  it("keeps adding a person from this server reachable, as a quiet link", () => {
    renderMenu();
    open();
    fireEvent.click(entry("sharing:menu.share")!);
    fireEvent.click(screen.getByRole("button", { name: "sharing:tripShare.addLocal" }));
    expect(pick).toHaveBeenCalledWith("companions");
  });

  it("hands the link button to the existing public-link dialog", () => {
    renderMenu();
    open();
    fireEvent.click(entry("sharing:menu.share")!);
    fireEvent.click(screen.getByRole("button", { name: "sharing:tripShare.createLink" }));
    expect(pick).toHaveBeenCalledWith("link");
  });

  it("says why other-server sharing is blocked only inside the dialog, never in the menu", () => {
    block.reason = "switchOff";
    renderMenu();
    open();
    expect(screen.queryByTestId("remote-share-blocked")).toBeNull();
    fireEvent.click(entry("sharing:menu.share")!);
    expect(screen.getByTestId("remote-share-blocked")).toHaveTextContent(
      "sharing:menu.remoteBlocked.switchOff"
    );
  });

  it("opens the export dialog from the menu", () => {
    renderMenu();
    open();
    fireEvent.click(entry("trips:export.button")!);
    expect(screen.getByText("export-dialog")).toBeInTheDocument();
  });

  it("asks nothing is deleted by the menu itself: delete only calls the page's confirm", () => {
    const { onDelete } = renderMenu();
    open();
    fireEvent.click(entry("common:buttons.delete")!);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("offers the route share only where TravTrack is", () => {
    renderMenu();
    open();
    expect(entry("sharing:menu.route")).toBeNull();
  });

  it("offers the route share on a running or upcoming trip where TravTrack is offered", () => {
    travTrack.on = true;
    for (const status of ["in_progress", "planned"] as const) {
      const { unmount } = render(
        <TripMoreMenu
          trip={{ ...trip, status } as Trip}
          language="de"
          onDelete={vi.fn()}
          onChanged={vi.fn()}
        />
      );
      open();
      expect(entry("sharing:menu.route")).not.toBeNull();
      unmount();
    }
  });

  it("has no route share on a completed trip, even with TravTrack on", () => {
    travTrack.on = true;
    renderMenu({ status: "completed" });
    open();
    expect(entry("sharing:menu.route")).toBeNull();
    expect(entry("sharing:menu.share")).not.toBeNull();
  });

  it("no longer carries the other-server entry — it is a section of the Teilen dialog", () => {
    renderMenu();
    open();
    expect(entry("trips:menu.remote")).toBeNull();
  });

  it("shows the shared demo account neither sharing, the route nor a summary", () => {
    demo.shared = true;
    travTrack.on = true;
    renderMenu();
    open();
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual([
      "trips:export.button",
      "changeHistory:menu",
      PROVENANCE,
      PURPOSE,
      "common:buttons.delete",
    ]);
  });
});

describe("TripMoreMenu — origin, purpose and the link live in Mehr, not on the page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    demo.shared = false;
    sharingApiMock.groupId = null;
    sharingApiMock.loadFailed = false;
  });

  it("opens the origin of the facts and the purpose transfer as dialogs from Mehr", () => {
    renderMenu();
    open();
    fireEvent.click(entry(PROVENANCE)!);
    expect(within(screen.getByRole("dialog")).getByText("remembered-editor")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    open();
    fireEvent.click(entry(PURPOSE)!);
    expect(within(screen.getByRole("dialog")).getByText("purpose-action")).toBeInTheDocument();
  });

  it("offers no unlink on a trip that is not linked", () => {
    renderMenu();
    open();
    expect(entry("trips:menu.unlink")).toBeNull();
  });

  it("says the link state could not be read instead of silently dropping the unlink entry", () => {
    sharingApiMock.loadFailed = true;
    renderMenu();
    open();
    const item = screen.getByRole("menuitem", { name: "trips:menu.unlink" });
    expect(item).toBeDisabled();
    expect(item).toHaveAttribute("title", "trips:menu.linkLoadFailed");
  });

  it("unlinks through ONE modal: only the link, or delete my copy, each with its endpoint", async () => {
    sharingApiMock.groupId = "g1";
    sharingApiMock.leaveGroup.mockResolvedValue(undefined);
    const { onDelete } = renderMenu();
    open();
    const unlink = screen.getByRole("menuitem", { name: "trips:menu.unlink" });
    fireEvent.click(unlink);
    const dialog = screen.getByRole("dialog");
    // Nothing is chosen for the reader: the confirm button waits for an answer.
    const confirm = within(dialog).getByRole("button", { name: "trips:unlink.confirm" });
    expect(confirm).toBeDisabled();
    expect(within(dialog).getByText("trips:unlink.keepTitle")).toBeInTheDocument();
    expect(within(dialog).getByText("trips:unlink.deleteTitle")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByLabelText(/trips:unlink.keepTitle/));
    fireEvent.click(confirm);
    await waitFor(() => expect(sharingApiMock.leaveGroup).toHaveBeenCalledWith("t1"));
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("deletes only the reader's copy through the page's delete when that choice is confirmed", async () => {
    sharingApiMock.groupId = "g1";
    const { onDelete } = renderMenu();
    open();
    fireEvent.click(screen.getByRole("menuitem", { name: "trips:menu.unlink" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByLabelText(/trips:unlink.deleteTitle/));
    fireEvent.click(within(dialog).getByRole("button", { name: "trips:unlink.deleteConfirm" }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));
    expect(sharingApiMock.leaveGroup).not.toHaveBeenCalled();
  });
});

describe("TripMoreMenu — the AI summary entry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    block.reason = null;
    llm.current = true;
    demo.shared = false;
    travTrack.on = false;
    summarize.mockResolvedValue({ summary: "…", model: "m", language: "en", durationMs: 1 });
  });

  it("is absent where the instance has no text model", () => {
    llm.current = false;
    renderMenu();
    open();
    expect(entry("trips:menu.summaryNone")).toBeNull();
  });

  it("is absent where an admin switched the model off", () => {
    llm.current = "disabled";
    renderMenu();
    open();
    expect(entry("trips:menu.summaryNone")).toBeNull();
  });

  it("stays while the capability answer is still outstanding", () => {
    llm.current = null;
    renderMenu();
    open();
    expect(entry("trips:menu.summaryNone")).not.toBeNull();
  });

  it("says 'again' on a trip that already has a summary", () => {
    renderMenu({ summary: "Elf Tage." });
    open();
    expect(entry("trips:menu.summaryAgain")).not.toBeNull();
  });

  it("writes the summary in the reader's language and reloads the trip", async () => {
    const { onChanged } = renderMenu();
    open();
    fireEvent.click(entry("trips:menu.summaryNone")!);
    await waitFor(() => expect(summarize).toHaveBeenCalledWith("t1", "de"));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("names the admin switch when the server refuses with LLM_DISABLED after the page loaded", async () => {
    summarize.mockRejectedValue({ response: { status: 503, data: { code: "LLM_DISABLED" } } });
    renderMenu();
    open();
    fireEvent.click(entry("trips:menu.summaryNone")!);
    await waitFor(() => expect(addToast).toHaveBeenCalledWith("error", "trips:summary.disabled"));
  });

  describe("the re-cut entry follows the server's dayRule (ADR 0004)", () => {
    const RECUT = "trips:menu.recuttrips:menu.recutHint";
    const dated = { startDate: "2026-11-01T00:00:00.000Z" } as Partial<Trip>;

    it("is offered for a trip that began before the cutover", () => {
      renderMenu({ ...dated, dayRule: { recut: false, startsBeforeCutover: true } });
      open();
      expect(entry(RECUT)).not.toBeNull();
    });

    it("is offered for a trip that already carries a re-cut, so it can be undone", () => {
      renderMenu({ ...dated, dayRule: { recut: true, startsBeforeCutover: false } });
      open();
      expect(entry(RECUT)).not.toBeNull();
    });

    it("is absent for a trip that began after the cutover and was never re-cut", () => {
      renderMenu({
        ...dated,
        travelDay: null,
        dayRule: { recut: false, startsBeforeCutover: false },
      });
      open();
      expect(entry(RECUT)).toBeNull();
    });

    it("is absent on a server that sends no dayRule, even with a travelDay", () => {
      renderMenu({ ...dated, travelDay: null });
      open();
      expect(entry(RECUT)).toBeNull();
    });
  });
});
