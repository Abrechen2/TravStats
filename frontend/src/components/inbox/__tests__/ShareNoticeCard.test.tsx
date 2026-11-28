import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import ShareNoticeCard from "../ShareNoticeCard";
import type { ShareNotice } from "../../../types/sharing";

/**
 * A share notice is a change already applied (owner decision 3, kept), shown on
 * the pending-update card's anatomy (spec 2026-10-16, D12): a kind pill, the
 * entry, the first changes inline, the rest behind Details — and undo as the
 * primary action while it is still possible.
 */
const notice = (over: Partial<ShareNotice>): ShareNotice => ({
  id: "n1",
  kind: "updated",
  entityType: "flight",
  entityKey: null,
  after: { label: "TP571 FRA → LIS", tripId: "t1", entryId: "f1" },
  createdAt: "2026-10-16T08:00:00.000Z",
  readAt: null,
  undoneAt: null,
  actor: { id: "u-anna", username: "anna", displayName: "Anna" },
  remoteActor: null,
  changes: [
    { field: "gate", before: { kind: "text", value: "A1" }, after: { kind: "text", value: "B12" } },
    { field: "terminal", before: { kind: "empty" }, after: { kind: "text", value: "2" } },
    {
      field: "aircraft",
      before: { kind: "text", value: "A320" },
      after: { kind: "text", value: "A321" },
    },
    {
      field: "status",
      before: { kind: "text", value: "scheduled" },
      after: { kind: "text", value: "flown" },
    },
  ],
  ...over,
});
const renderCard = (
  n: ShareNotice,
  handlers = { onRead: vi.fn(), onUndo: vi.fn(), onDeleteCopy: vi.fn() }
) => {
  render(
    <MemoryRouter>
      <ShareNoticeCard notice={n} busy={false} error={null} {...handlers} />
    </MemoryRouter>
  );
  return handlers;
};

describe("ShareNoticeCard", () => {
  it("makes undo the primary action of an applied change", async () => {
    const h = renderCard(notice({}));
    expect(screen.getByText("sharing:inbox.notices.kinds.updated")).toBeTruthy();
    expect(screen.getByText("TP571 FRA → LIS")).toBeTruthy();
    const undo = screen.getByRole("button", { name: "sharing:inbox.notices.undo" });
    expect(undo.getAttribute("data-variant")).toBe("primary");
    await userEvent.click(undo);
    expect(h.onUndo).toHaveBeenCalled();
  });

  it("says an own entry was moved in from another trip, and offers to move it back", async () => {
    const h = renderCard(
      notice({
        kind: "created",
        changes: [],
        after: {
          label: "TP576 LIS → FRA",
          tripId: "t1",
          entryId: "f1",
          joined: true,
          movedFrom: { tripId: "t-old", tripName: "Lissabon allein" },
        },
      })
    );
    expect(screen.getByText("sharing:inbox.notices.joinedMoved")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "sharing:inbox.notices.undoMove" }));
    expect(h.onUndo).toHaveBeenCalled();
  });

  it("says the trip was shared when the share itself moved the own entry", () => {
    renderCard(
      notice({
        kind: "created",
        changes: [],
        after: {
          label: "TP571 FRA → LIS",
          tripId: "t1",
          entryId: "f1",
          joined: true,
          via: "share",
          movedFrom: { tripId: "t-old", tripName: "Portugal 2025" },
        },
      })
    );
    expect(screen.getByText("sharing:inbox.notices.joinedMovedOnShare")).toBeTruthy();
    expect(screen.getByRole("button", { name: "sharing:inbox.notices.undoMove" })).toBeTruthy();
  });

  it("offers no undo for a plain join", () => {
    renderCard(
      notice({
        kind: "created",
        changes: [],
        after: { label: "TP576", tripId: "t1", joined: true },
      })
    );
    expect(screen.getByText("sharing:inbox.notices.joined")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /undo/ })).toBeNull();
  });

  it("shows three changes inline and the rest in the details", async () => {
    renderCard(notice({}));
    expect(screen.getByText("B12")).toBeTruthy();
    expect(screen.queryByText("flown")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "sharing:inbox.notices.details" }));
    await userEvent.click(screen.getByRole("button", { name: /sharing:fields.status/ }));
    expect(screen.getByText("flown")).toBeTruthy();
  });

  it("reports the Details toggle state with aria-expanded", async () => {
    renderCard(notice({}));
    const toggle = screen.getByRole("button", { name: "sharing:inbox.notices.details" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows all changes and no Details button when there are three or fewer", () => {
    renderCard(notice({ changes: notice({}).changes.slice(0, 3) }));
    expect(screen.getAllByTestId("share-change")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "sharing:inbox.notices.details" })).toBeNull();
  });

  it("offers deleting the own copy after a delete, and no undo there", () => {
    renderCard(notice({ kind: "deleted", changes: [] }));
    expect(screen.getByRole("button", { name: "sharing:inbox.notices.deleteCopy" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "sharing:inbox.notices.undo" })).toBeNull();
  });

  it("offers no undo once it is undone, and says so", () => {
    renderCard(notice({ undoneAt: "2026-10-16T09:00:00.000Z" }));
    expect(screen.queryByRole("button", { name: "sharing:inbox.notices.undo" })).toBeNull();
    expect(screen.getByText("sharing:inbox.notices.undone")).toBeTruthy();
  });

  it("names a person on another server with their server (F-S4d)", () => {
    renderCard(notice({ actor: null, remoteActor: { displayName: "Ben", origin: "far.example" } }));
    expect(screen.getByText(/sharing:inbox\.notices\.remoteName ·/)).toBeTruthy();
    expect(screen.queryByText(/Anna/)).toBeNull();
  });

  it("says through which server a relayed change came", () => {
    renderCard(
      notice({
        actor: null,
        remoteActor: { displayName: "Cleo", origin: "c.example", via: "home.example" },
      })
    );
    expect(screen.getByText(/sharing:inbox\.notices\.remoteNameVia ·/)).toBeTruthy();
  });

  it("shows a request from another server to add someone, with its note and no undo (F-S4e)", () => {
    renderCard(
      notice({
        kind: "add-request",
        entityType: "trip",
        entityKey: "t1",
        actor: null,
        remoteActor: { displayName: "Ben", origin: "far.example" },
        after: {
          tripName: "Lissabon",
          person: { displayName: "Bea", origin: "https://far.example" },
          note: "Sie fährt mit.",
        },
        changes: [],
      })
    );
    expect(screen.getByText("sharing:inbox.notices.kinds.add-request")).toBeTruthy();
    expect(screen.getByText(/sharing:inbox\.notices\.addRequestFrom/)).toBeTruthy();
    expect(screen.getByTestId("share-add-request-note").textContent).toBe("Sie fährt mit.");
    expect(screen.queryByRole("button", { name: "sharing:inbox.notices.undo" })).toBeNull();
    expect(screen.getByRole("link", { name: "sharing:inbox.notices.open" })).toBeTruthy();
  });

  it("says when someone withdrew the consent, not just left (F-S4e)", () => {
    renderCard(
      notice({
        kind: "left",
        entityType: "trip",
        entityKey: "t1",
        actor: null,
        remoteActor: { displayName: "Ben", origin: "far.example" },
        after: { tripName: "Lissabon", revoked: true },
        changes: [],
      })
    );
    expect(screen.getByText(/sharing:inbox\.notices\.leftRevoked/)).toBeTruthy();
  });

  it("shows a conflict as both values, with the two answers instead of undo", async () => {
    const onResolve = vi.fn();
    render(
      <MemoryRouter>
        <ShareNoticeCard
          notice={notice({
            kind: "conflict",
            actor: null,
            remoteActor: { displayName: "Ben", origin: "far.example" },
            changes: notice({}).changes.slice(0, 1),
          })}
          busy={false}
          error={null}
          onRead={vi.fn()}
          onUndo={vi.fn()}
          onDeleteCopy={vi.fn()}
          onResolve={onResolve}
        />
      </MemoryRouter>
    );
    expect(screen.getByText("sharing:inbox.notices.kinds.conflict")).toBeTruthy();
    expect(screen.getByText("sharing:inbox.notices.conflict")).toBeTruthy();
    expect(screen.getAllByTestId("share-conflict")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "sharing:inbox.notices.undo" })).toBeNull();
    const theirs = screen.getByRole("button", { name: "sharing:inbox.notices.takeTheirs" });
    expect(theirs.getAttribute("data-variant")).toBe("primary");
    await userEvent.click(theirs);
    await userEvent.click(screen.getByRole("button", { name: "sharing:inbox.notices.keepMine" }));
    expect(onResolve.mock.calls).toEqual([["theirs"], ["mine"]]);
  });

  it("offers no answer to a conflict already decided, and says so", () => {
    renderCard(notice({ kind: "conflict", undoneAt: "2026-10-16T09:00:00.000Z" }));
    expect(screen.queryByRole("button", { name: "sharing:inbox.notices.takeTheirs" })).toBeNull();
    expect(screen.getByText("sharing:inbox.notices.resolved")).toBeTruthy();
  });

  it("shows a refused action on the card as an alert", () => {
    render(
      <MemoryRouter>
        <ShareNoticeCard
          notice={notice({})}
          busy={false}
          error="stale"
          onRead={vi.fn()}
          onUndo={vi.fn()}
          onDeleteCopy={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.getByRole("alert").textContent).toBe("stale");
  });

  it("asks about a possible duplicate with Link and Keep, and hides both once answered", async () => {
    const onDuplicate = vi.fn();
    const dup = notice({
      kind: "created",
      changes: [],
      after: {
        label: "TP576 LIS → FRA",
        tripId: "t1",
        entryId: "f-copy",
        possibleDuplicate: { entryId: "f-own", tripId: "t-old", tripName: "Lissabon allein" },
      },
    });
    const { unmount } = render(
      <MemoryRouter>
        <ShareNoticeCard
          notice={dup}
          busy={false}
          error={null}
          onRead={vi.fn()}
          onUndo={vi.fn()}
          onDeleteCopy={vi.fn()}
          onDuplicate={onDuplicate}
        />
      </MemoryRouter>
    );
    expect(screen.getByText("sharing:inbox.notices.possibleDuplicate")).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "sharing:inbox.notices.duplicateLink" })
    );
    expect(onDuplicate).toHaveBeenCalledWith("link");
    await userEvent.click(
      screen.getByRole("button", { name: "sharing:inbox.notices.duplicateKeep" })
    );
    expect(onDuplicate).toHaveBeenCalledWith("keep");
    unmount();

    renderCard(
      notice({
        kind: "created",
        changes: [],
        after: {
          ...dup.after,
          possibleDuplicate: {
            entryId: "f-own",
            tripId: "t-old",
            tripName: "Lissabon allein",
            resolved: "kept",
          },
        },
      })
    );
    expect(screen.getByText("sharing:inbox.notices.duplicateKept")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "sharing:inbox.notices.duplicateLink" })
    ).toBeNull();
  });

  it("words a resync's twin as a merge proposal, not as an added entry (rc.52)", async () => {
    const onDuplicate = vi.fn();
    render(
      <MemoryRouter>
        <ShareNoticeCard
          notice={notice({
            kind: "created",
            changes: [],
            after: {
              label: "Emirates Palace",
              tripId: "t1",
              entryId: "s-own",
              possibleDuplicate: {
                entryId: "s-own",
                tripId: "t1",
                tripName: "Abu Dhabi",
                twin: true,
              },
            },
          })}
          busy={false}
          error={null}
          onRead={vi.fn()}
          onUndo={vi.fn()}
          onDeleteCopy={vi.fn()}
          onDuplicate={onDuplicate}
        />
      </MemoryRouter>
    );
    expect(screen.getByText("sharing:inbox.notices.twinProposal")).toBeTruthy();
    expect(screen.queryByText("sharing:inbox.notices.created")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "sharing:inbox.notices.duplicateLink" })
    );
    expect(onDuplicate).toHaveBeenCalledWith("link");
  });
});
