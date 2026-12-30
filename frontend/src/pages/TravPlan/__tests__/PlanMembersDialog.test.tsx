import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { PlanMembersDialog } from "../PlanMembersDialog";
import type { PlanCollab } from "../../../lib/api/travplan";

const mocks = vi.hoisted(() => ({
  invite: vi.fn(),
  consents: vi.fn(),
  friends: vi.fn(),
  request: vi.fn(),
  remove: vi.fn(),
  leave: vi.fn(),
  share: vi.fn(),
  t: (key: string) => key,
}));
vi.mock("../../../hooks/useTranslation", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("../../../lib/api/sharing", () => ({
  sharingApi: { listConsents: mocks.consents, requestConsent: mocks.request },
}));
vi.mock("../../../lib/api/friends", () => ({ friendsApi: { list: mocks.friends } }));
vi.mock("../../../lib/api/travplan", () => ({
  travplanApi: {
    invite: mocks.invite,
    removeMember: mocks.remove,
    leave: mocks.leave,
    shareWithMember: mocks.share,
  },
}));

const member = (over: object) => ({
  id: "m",
  kind: "local",
  displayName: "Anna",
  username: "anna",
  role: "editor",
  status: "active",
  createdAt: "2026-11-02T10:00:00.000Z",
  decidedAt: null,
  shared: false,
  ...over,
});
const collab = (isOwner: boolean): PlanCollab =>
  ({
    self: { memberId: "me", kind: isOwner ? "owner" : "local", isOwner },
    members: [member({ id: "me", kind: "owner", displayName: "Papa", role: "owner" }), member({})],
    notices: [],
  }) as PlanCollab;

beforeEach(() => {
  mocks.consents.mockReset().mockResolvedValue({ incoming: [], outgoing: [] });
  mocks.friends.mockReset().mockResolvedValue({ friends: [], requests: [] });
  mocks.request.mockReset().mockResolvedValue({ status: "pending" });
  for (const m of [mocks.invite, mocks.remove, mocks.leave, mocks.share]) m.mockReset();
});

describe("PlanMembersDialog", () => {
  async function refused(direction: "MINE" | "THEIRS") {
    mocks.invite.mockRejectedValueOnce({
      response: { status: 403, data: { code: "PLAN_MEMBER_CONSENT_" + direction } },
    });
    render(
      <MemoryRouter>
        <PlanMembersDialog
          tripId="t"
          collab={collab(true)}
          onClose={vi.fn()}
          onChanged={vi.fn()}
          onLeft={vi.fn()}
        />
      </MemoryRouter>
    );
    await userEvent.type(screen.getByLabelText("members.username"), "Berta ");
    await userEvent.click(screen.getByRole("button", { name: "members.invite" }));
  }

  it("offers a separate outgoing request and explains the return request when both are missing", async () => {
    await refused("MINE");
    expect(await screen.findByText("members.askBack")).toBeInTheDocument();
    expect(mocks.request).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "members.request" }));
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("Berta");
    expect(await screen.findByText("members.wait")).toBeInTheDocument();
    expect(mocks.invite).toHaveBeenCalledTimes(1);
  });

  it("links to the matching pending request and avoids asking twice", async () => {
    const row = { person: { username: "berta" }, status: "pending", id: "c2" };
    mocks.consents.mockResolvedValue({
      incoming: [{ ...row, person: { username: "other" }, id: "c1" }, row],
      outgoing: [row],
    });
    await refused("MINE");
    expect(await screen.findByRole("link", { name: "members.inbox" })).toHaveAttribute(
      "href",
      "/pending-updates?tab=sharing&request=c2"
    );
    expect(screen.queryByText("members.request")).not.toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText("members.username"));
    expect(screen.queryByText("members.inbox")).not.toBeInTheDocument();
  });

  it("keeps a failed request visible and available for retry", async () => {
    mocks.request.mockRejectedValueOnce(new Error("offline"));
    mocks.consents.mockResolvedValue({
      incoming: [{ person: { username: "berta" }, status: "accepted" }],
      outgoing: [],
    });
    await refused("THEIRS");
    const button = await screen.findByRole("button", { name: "members.request" });
    expect(screen.queryByText("members.askBack")).not.toBeInTheDocument();
    await userEvent.click(button);
    expect(await screen.findByText("sharing:settings.errors.requestFailed")).toBeInTheDocument();
    expect(button).toBeEnabled();
  });

  it("uses the friend's plan switches for an existing connection", async () => {
    mocks.friends.mockResolvedValue({
      friends: [{ username: "berta", kind: "local", key: "local:2", state: "active" }],
      requests: [],
    });
    await refused("THEIRS");
    expect(await screen.findByRole("link", { name: "members.friends" })).toHaveAttribute(
      "href",
      "/freunde?person=local%3A2"
    );
    expect(screen.queryByText("members.request")).not.toBeInTheDocument();
  });

  it("says whose consent is missing when an invitation is refused", async () => {
    mocks.invite.mockRejectedValueOnce({
      response: { status: 403, data: { code: "PLAN_MEMBER_CONSENT_THEIRS" } },
    });
    render(
      <PlanMembersDialog
        tripId="t"
        collab={collab(true)}
        onClose={vi.fn()}
        onChanged={vi.fn().mockResolvedValue(undefined)}
        onLeft={vi.fn()}
      />
    );
    await userEvent.type(screen.getByLabelText("members.username"), "berta");
    await userEvent.click(screen.getByRole("button", { name: "members.invite" }));
    expect(await screen.findByText("errors.PLAN_MEMBER_CONSENT_THEIRS")).toBeInTheDocument();
  });

  it("offers a co-planner to leave, and neither to invite nor to remove anybody", async () => {
    mocks.leave.mockResolvedValueOnce({ left: true });
    const onLeft = vi.fn();
    render(
      <PlanMembersDialog
        tripId="t"
        collab={collab(false)}
        onClose={vi.fn()}
        onChanged={vi.fn()}
        onLeft={onLeft}
      />
    );
    expect(screen.queryByRole("button", { name: "members.invite" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "members.remove" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "members.leave" }));
    expect(onLeft).toHaveBeenCalled();
  });

  it("reports a linked copy that could not be made instead of calling it shared", async () => {
    mocks.share.mockResolvedValueOnce({ memberId: "m", ok: false, code: "SHARE_USER_NOT_FOUND" });
    render(
      <PlanMembersDialog
        tripId="t"
        collab={collab(true)}
        onClose={vi.fn()}
        onChanged={vi.fn().mockResolvedValue(undefined)}
        onLeft={vi.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "members.shareNow" }));
    expect(await screen.findByText("errors.SHARE_USER_NOT_FOUND")).toBeInTheDocument();
  });
});
