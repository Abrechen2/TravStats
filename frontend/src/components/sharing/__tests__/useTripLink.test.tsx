import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

import { sharingApi } from "../../../lib/api/sharing";
import { useTripLink } from "../useTripLink";

vi.mock("../../../lib/api/sharing", () => ({
  sharingApi: { tripSharing: vi.fn(), leaveGroup: vi.fn(), resyncTrip: vi.fn() },
}));
const addToast = vi.hoisted(() => vi.fn());
const pageError = vi.hoisted(() => vi.fn());
vi.mock("../../../store/toastStore", () => ({
  useToastStore: (sel: (s: { addToast: () => void }) => unknown) => sel({ addToast }),
}));
vi.mock("../../../store/pageErrorStore", () => ({ reportPageError: pageError }));
vi.mock("../../../hooks/useIsDemoAccount", () => ({ useIsDemoAccount: () => false }));
vi.mock("../../../lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
const api = vi.mocked(sharingApi);

describe("useTripLink — the link actions of the trip's Mehr menu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.tripSharing.mockResolvedValue({ groupId: "g1" } as never);
  });

  it("knows the trip is linked once the sharing state has loaded", async () => {
    const onChanged = vi.fn();
    const { result } = renderHook(() => useTripLink("t1", onChanged));
    expect(result.current.groupId).toBeNull();
    await waitFor(() => expect(result.current.groupId).toBe("g1"));
  });

  it("fetches missing entries of the linked trip and names a server it could not reach (rc.52)", async () => {
    api.resyncTrip.mockResolvedValue({
      tripId: "t1",
      copied: 1,
      proposed: 1,
      withheld: 0,
      held: 0,
      remote: [
        {
          origin: "https://vater.example",
          displayName: "Vater",
          status: "unreachable",
          sent: 0,
          requested: 0,
          withheld: 0,
        },
      ],
    } as never);
    const onChanged = vi.fn();
    const { result } = renderHook(() => useTripLink("t1", onChanged));
    await waitFor(() => expect(result.current.groupId).toBe("g1"));
    await act(async () => result.current.resync());
    expect(api.resyncTrip).toHaveBeenCalledWith("t1");
    expect(addToast).toHaveBeenCalledWith("success", "sharing:trip.resyncDone");
    expect(pageError).toHaveBeenCalledWith("sharing:trip.resyncUnreachable");
    expect(onChanged).toHaveBeenCalled();
  });

  it("unlink leaves the group and reports a failure instead of closing silently", async () => {
    const { result } = renderHook(() => useTripLink("t1", vi.fn()));
    await waitFor(() => expect(result.current.groupId).toBe("g1"));
    api.leaveGroup.mockRejectedValueOnce(new Error("boom"));
    let ok = true;
    await act(async () => {
      ok = await result.current.unlink();
    });
    expect(ok).toBe(false);
    expect(pageError).toHaveBeenCalled();
    api.leaveGroup.mockResolvedValueOnce(undefined);
    await act(async () => {
      ok = await result.current.unlink();
    });
    expect(ok).toBe(true);
    expect(api.leaveGroup).toHaveBeenCalledWith("t1");
  });
});
