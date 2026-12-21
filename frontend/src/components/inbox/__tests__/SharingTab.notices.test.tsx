import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import SharingTab from "../SharingTab";
import { sharingApi } from "../../../lib/api/sharing";
import type { ShareNotice } from "../../../types/sharing";

/**
 * Trip sharing S2 in the inbox: a change notice lists every changed fact with
 * old and new value (times on the place's clock), undo calls the server and
 * reloads, a refused undo is shown on the notice naming what changed since,
 * and a delete notice offers deleting the own copy.
 */

// Interpolation visible: the sentence must carry the fields it names.
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && "fields" in options ? `${key} [${String(options.fields)}]` : key,
    i18n: {
      language: "en",
      changeLanguage: vi.fn().mockResolvedValue(undefined),
      isInitialized: true,
    },
  }),
  Trans: ({ children }: { children: unknown }) => children,
  initReactI18next: { type: "3rdParty", init: vi.fn() },
}));

vi.mock("../../../lib/api/sharing", () => ({
  sharingApi: {
    listConsents: vi.fn(),
    listNotices: vi.fn(),
    listPending: vi.fn(async () => []),
    listBusinessHolds: vi.fn(async () => []),
    answerConsent: vi.fn(),
    markNoticeRead: vi.fn(),
    undoNotice: vi.fn(),
    deleteOwnCopy: vi.fn(),
    resolveConflict: vi.fn(),
    resolveDuplicate: vi.fn(),
    linkIdenticalTwins: vi.fn(),
  },
}));

// Trips offered from other servers: off unless a test turns them on.
const remote = vi.hoisted(() => ({
  status: vi.fn(async () => ({ available: false })),
  listOffers: vi.fn(async () => [] as unknown[]),
}));
vi.mock("../../../lib/api/sharingRemote", () => ({ sharingRemoteApi: remote }));
// Local link proposals load beside the offers; none here (Codex P1, 2026-11-27).
vi.mock("../../../lib/api/sharingLink", () => ({
  sharingLinkApi: { receivedProposals: vi.fn().mockResolvedValue([]) },
}));

// The real globe paints a canvas jsdom cannot; keep its status semantics.
vi.mock("../../GlobeLoader", () => ({
  GlobeLoader: ({ label }: { label?: string }) => <div role="status" aria-label={label} />,
}));

const addToast = vi.fn();
const toastState = { addToast: (...args: unknown[]) => addToast(...args) };
vi.mock("../../../store/toastStore", () => ({
  useToastStore: (selector: (s: typeof toastState) => unknown) => selector(toastState),
}));

const api = vi.mocked(sharingApi);
const anna = { id: "u-anna", username: "anna", displayName: "Anna" };

const updated: ShareNotice = {
  id: "n-up",
  kind: "updated",
  entityType: "flight",
  entityKey: null,
  after: { label: "TP571 FRA → LIS", tripId: "trip-1", entryId: "f-1" },
  createdAt: "2026-10-09T10:05:00.000Z",
  readAt: null,
  undoneAt: null,
  actor: anna,
  remoteActor: null,
  changes: [
    { field: "gate", before: { kind: "empty" }, after: { kind: "text", value: "B12" } },
    {
      field: "departureTime",
      before: {
        kind: "time",
        value: {
          utc: "2025-05-01T06:00:00.000Z",
          zone: "Europe/Berlin",
          offset: "+02:00",
          local: "2025-05-01T08:00:00",
          precision: "minute",
        },
      },
      after: {
        kind: "time",
        value: {
          utc: "2025-05-01T08:30:00.000Z",
          zone: "Europe/Berlin",
          offset: "+02:00",
          local: "2025-05-01T10:30:00",
          precision: "minute",
        },
      },
    },
  ],
};

const deleted: ShareNotice = {
  ...updated,
  id: "n-del",
  kind: "deleted",
  after: { label: "Hotel Avenida Palace", tripId: "trip-1", entryId: "s-1", reason: "deleted" },
  entityType: "lodgingStay",
  remoteActor: null,
  changes: [],
};

function renderTab() {
  render(
    <MemoryRouter>
      <SharingTab />
    </MemoryRouter>
  );
}

describe("SharingTab — change notices (S2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listConsents.mockResolvedValue({ incoming: [], outgoing: [] });
    api.listNotices.mockResolvedValue([updated, deleted]);
  });

  it("lists what changed, old and new, the time on the place's clock", async () => {
    renderTab();
    const [row] = await screen.findAllByTestId("share-notice");
    const changes = within(row).getAllByTestId("share-change");
    expect(changes).toHaveLength(2);
    expect(changes[0].textContent).toContain("—");
    expect(changes[0].textContent).toContain("B12");
    // The wall clock at the airport, not the browser's zone.
    expect(changes[1].textContent).toContain("08:00");
    expect(changes[1].textContent).toContain("10:30");
    expect(within(row).getByRole("link")).toHaveProperty(
      "href",
      expect.stringContaining("/trips/trip-1")
    );
  });

  it("undoes a change and reloads", async () => {
    api.undoNotice.mockResolvedValue(undefined);
    renderTab();
    const [row] = await screen.findAllByTestId("share-notice");
    await userEvent.click(within(row).getByRole("button", { name: "sharing:inbox.notices.undo" }));
    expect(api.undoNotice).toHaveBeenCalledWith("n-up");
    await waitFor(() => expect(api.listNotices).toHaveBeenCalledTimes(2));
    expect(addToast).toHaveBeenCalledWith("success", "sharing:inbox.messages.undone");
  });

  it("shows a stale undo as itself, naming the fields that changed since", async () => {
    api.undoNotice.mockRejectedValue({
      isAxiosError: true,
      response: { status: 409, data: { code: "SHARE_UNDO_STALE", fields: "gate,terminal" } },
    });
    renderTab();
    const [row] = await screen.findAllByTestId("share-notice");
    await userEvent.click(within(row).getByRole("button", { name: "sharing:inbox.notices.undo" }));
    const alert = await within(row).findByRole("alert");
    expect(alert.textContent).toContain("sharing:errors.undoStaleFields");
    expect(alert.textContent).toContain("sharing:fields.gate");
    expect(alert.textContent).toContain("sharing:fields.terminal");
  });

  it("answers a conflict with another server, and shows a moved copy as itself (F-S4d)", async () => {
    const conflict: ShareNotice = {
      ...updated,
      id: "n-conflict",
      kind: "conflict",
      actor: null,
      remoteActor: { displayName: "Ben", origin: "far.example" },
    };
    api.listNotices.mockResolvedValue([conflict]);
    api.resolveConflict.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 409,
        data: { code: "SHARE_REMOTE_CONFLICT_STALE", fields: "gate" },
      },
    });
    renderTab();
    const [row] = await screen.findAllByTestId("share-notice");
    const theirs = within(row).getByRole("button", { name: "sharing:plain.takeTheirsMany" });
    await userEvent.click(theirs);
    expect(api.resolveConflict).toHaveBeenCalledWith("n-conflict", "theirs");
    const alert = await within(row).findByRole("alert");
    expect(alert.textContent).toContain("sharing:errors.conflictStaleFields");
    expect(alert.textContent).toContain("sharing:fields.gate");
    expect(addToast).not.toHaveBeenCalledWith("success", expect.anything());
    // rc.52: the server refreshed the stale notice; the card re-reads it instead of a dead button.
    await waitFor(() => expect(api.listNotices).toHaveBeenCalledTimes(2));

    api.resolveConflict.mockResolvedValueOnce({});
    await userEvent.click(within(row).getByRole("button", { name: "sharing:plain.keepMineMany" }));
    expect(api.resolveConflict).toHaveBeenLastCalledWith("n-conflict", "mine");
    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith("success", "sharing:inbox.messages.resolved")
    );
  });

  it("a conflict the copy already settled closes with its own short message (rc.52)", async () => {
    api.listNotices.mockResolvedValue([
      { ...updated, id: "n-c2", kind: "conflict", actor: null, remoteActor: null },
    ]);
    api.resolveConflict.mockResolvedValueOnce({ alreadySettled: true });
    renderTab();
    const [row] = await screen.findAllByTestId("share-notice");
    await userEvent.click(
      within(row).getByRole("button", { name: "sharing:plain.takeTheirsMany" })
    );
    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith("success", "sharing:inbox.messages.alreadySettled")
    );
  });

  it("shows any other refusal by its code, not as success", async () => {
    api.undoNotice.mockRejectedValue({
      isAxiosError: true,
      response: { status: 409, data: { code: "SHARE_COPY_NOT_FOUND" } },
    });
    renderTab();
    const [row] = await screen.findAllByTestId("share-notice");
    await userEvent.click(within(row).getByRole("button", { name: "sharing:inbox.notices.undo" }));
    expect((await within(row).findByRole("alert")).textContent).toBe("sharing:errors.copyNotFound");
    expect(addToast).not.toHaveBeenCalledWith("success", expect.anything());
  });

  describe("twin notices (forgejo#453)", () => {
    const twin = (id: string, over: Partial<ShareNotice> = {}): ShareNotice => ({
      ...updated,
      id,
      kind: "created",
      entityType: "placeVisit",
      changes: [],
      after: {
        label: "Castelo",
        tripId: "trip-1",
        entryId: "v-1",
        possibleDuplicate: { entryId: "v-1", tripId: "trip-1", tripName: "Lissabon", twin: true },
      },
      identicalTwin: true,
      ...over,
    });

    it("merges all identical twins in one request and says the counts", async () => {
      api.listNotices.mockResolvedValue([
        twin("t1"),
        twin("t2"),
        twin("t3", { identicalTwin: false }),
      ]);
      api.linkIdenticalTwins.mockResolvedValue({ linked: 2, waitingForPeer: 0, skipped: 0 });
      renderTab();
      await userEvent.click(await screen.findByTestId("share-link-identical"));
      expect(api.linkIdenticalTwins).toHaveBeenCalledTimes(1);
      expect(addToast).toHaveBeenCalledWith("success", "sharing:inbox.messages.twinsLinked");
    });

    it("offers no merge-all when no twin is identical", async () => {
      api.listNotices.mockResolvedValue([twin("t1", { identicalTwin: false })]);
      renderTab();
      await screen.findAllByTestId("share-notice");
      expect(screen.queryByTestId("share-link-identical")).toBeNull();
    });

    it("shows a failed merge-all as itself, never as success", async () => {
      api.listNotices.mockResolvedValue([twin("t1")]);
      api.linkIdenticalTwins.mockRejectedValue({
        isAxiosError: true,
        response: { status: 500, data: {} },
      });
      renderTab();
      await userEvent.click(await screen.findByTestId("share-link-identical"));
      await waitFor(() => expect(addToast).not.toHaveBeenCalledWith("success", expect.anything()));
    });

    it("a twin that waits for the other side has no merge button, and keep-both stays", async () => {
      api.listNotices.mockResolvedValue([
        twin("t1", { waitingForPeer: true, identicalTwin: false }),
      ]);
      renderTab();
      const [row] = await screen.findAllByTestId("share-notice");
      expect(within(row).getByTestId("share-waiting-for-peer")).toBeTruthy();
      expect(
        within(row).queryByRole("button", { name: "sharing:inbox.notices.duplicateLink" })
      ).toBeNull();
      expect(
        within(row).getByRole("button", { name: "sharing:inbox.notices.duplicateKeep" })
      ).toBeTruthy();
    });

    it("the 409 for a twin waiting on the other side is worded, not raw", async () => {
      api.listNotices.mockResolvedValue([twin("t1", { identicalTwin: false })]);
      api.resolveDuplicate.mockRejectedValue({
        isAxiosError: true,
        response: { status: 409, data: { code: "SHARE_TWIN_WAITING_FOR_PEER" } },
      });
      renderTab();
      const [row] = await screen.findAllByTestId("share-notice");
      await userEvent.click(
        within(row).getByRole("button", { name: "sharing:inbox.notices.duplicateLink" })
      );
      expect((await within(row).findByRole("alert")).textContent).toBe(
        "sharing:errors.twinWaitingForPeer"
      );
    });
  });

  it("offers deleting the own copy after a delete — and no undo there", async () => {
    api.deleteOwnCopy.mockResolvedValue({ kept: false });
    renderTab();
    const rows = await screen.findAllByTestId("share-notice");
    const del = rows[1];
    expect(within(del).queryByRole("button", { name: "sharing:inbox.notices.undo" })).toBeNull();
    await userEvent.click(
      within(del).getByRole("button", { name: "sharing:inbox.notices.deleteCopy" })
    );
    expect(api.deleteOwnCopy).toHaveBeenCalledWith("n-del");
    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith("success", "sharing:inbox.messages.copyDeleted")
    );
  });

  it("stops offering the delete once the own copy is gone (forgejo#314)", async () => {
    api.listNotices.mockResolvedValue([{ ...deleted, undoneAt: "2026-10-20T10:00:00Z" }]);
    renderTab();
    const [del] = await screen.findAllByTestId("share-notice");
    expect(
      within(del).queryByRole("button", { name: "sharing:inbox.notices.deleteCopy" })
    ).toBeNull();
    expect(within(del).getByText("sharing:inbox.notices.copyGone")).toBeInTheDocument();
  });

  describe("done notices collapse into the Erledigt box (owner, rc.52)", () => {
    const decided: ShareNotice = {
      ...updated,
      id: "n-decided",
      kind: "conflict",
      readAt: "2026-11-28T09:00:00.000Z",
      undoneAt: "2026-11-28T09:00:00.000Z",
      after: { ...updated.after, tripName: "Portugal", resolution: "mine" },
    };

    it("an open notice keeps its full card; a decided one is one line in the closed box", async () => {
      api.listNotices.mockResolvedValue([updated, decided]);
      renderTab();
      const cards = await screen.findAllByTestId("share-notice");
      expect(cards).toHaveLength(1);
      const box = screen.getByTestId("share-notices-done");
      const toggle = within(box).getByRole("button", { name: /sharing:inbox.done.title/ });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(within(box).queryByTestId("share-notice-done-line")).toBeNull();

      await userEvent.click(toggle);
      const [line] = within(box).getAllByTestId("share-notice-done-line");
      expect(line.textContent).toContain("Portugal");
      expect(line.textContent).toContain("sharing:inbox.done.conflictMine");
      expect(within(line).queryByTestId("share-notice")).toBeNull();

      // The full card only on expand.
      await userEvent.click(within(line).getByRole("button"));
      expect(within(line).getByTestId("share-notice")).toBeTruthy();
    });

    it("an undecided conflict stays open even once read", async () => {
      api.listNotices.mockResolvedValue([
        {
          ...decided,
          id: "n-open",
          undoneAt: null,
          after: { ...decided.after, resolution: undefined },
        },
      ]);
      renderTab();
      expect(await screen.findAllByTestId("share-notice")).toHaveLength(1);
      expect(screen.queryByTestId("share-notices-done")).toBeNull();
    });
  });
});
