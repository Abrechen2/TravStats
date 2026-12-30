import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BookingDropDialog } from "../BookingDropDialog";
import type { PlanCtx } from "../../planContext";
import { routePlan } from "../../route/__tests__/routeFixture";
import type { PlanBooking } from "../../../../lib/api/travplan";

const mocks = vi.hoisted(() => ({ read: vi.fn(), named: vi.fn() }));
vi.mock("../../route/nearbyPlaces", () => ({ namedPlace: mocks.named }));
vi.mock("../readBooking", () => ({ readBooking: mocks.read, MAX_PASTE_CHARS: 1000 }));
vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${Object.values(opts).join(",")}` : key,
  }),
}));
vi.mock("../../../../hooks/useEnabledDomains", () => ({
  useEnabledDomains: () => ({ isEnabled: () => true }),
}));
vi.mock("../../format", () => ({ planDay: (d: string | null) => d }));

const plan = routePlan();
plan.state.stages[0].mode = "ferry";
plan.state.stages[0].overnight = true;
const draft = (over: Partial<PlanBooking>): PlanBooking => ({
  ...plan.state.bookings[0],
  id: "new",
  reference: null,
  title: "Ticket",
  originPlace: "",
  place: "",
  ...over,
});
const setup = (hint = null) => {
  const runStep = vi.fn().mockResolvedValue(true);
  const ctx = {
    plan,
    state: plan.state,
    busy: false,
    days: ["2026-05-01", "2026-05-12"],
    runStep,
    onError: vi.fn(),
  } as unknown as PlanCtx;
  render(<BookingDropDialog ctx={ctx} hint={hint} initialFile={null} onClose={vi.fn()} />);
  return runStep;
};

describe("BookingDropDialog", () => {
  beforeEach(() => mocks.read.mockReset());

  it("never tries to file a co-planner's dropped PDF on the owner's trip", async () => {
    mocks.read.mockResolvedValue({ drafts: [], note: null });
    const editorPlan = routePlan({ self: { memberId: "editor", kind: "local", isOwner: false } });
    const ctx = {
      plan: editorPlan,
      state: editorPlan.state,
      busy: false,
      onError: vi.fn(),
    } as unknown as PlanCtx;
    render(
      <BookingDropDialog
        ctx={ctx}
        hint={null}
        initialFile={new File(["%PDF"], "a.pdf")}
        onClose={vi.fn()}
      />
    );
    await screen.findByText("drop.nothing");
    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({ retain: false }));
    expect(screen.getByText("members.fileNote")).toBeInTheDocument();
  });

  it("compares the ferry and only assigns after confirmation", async () => {
    mocks.read.mockResolvedValue({
      drafts: [
        draft({
          kind: "ferry",
          day: "2026-05-03",
          arrivalDay: "2026-05-03",
          arrivalTime: "22:15",
          originPlace: "Kiel",
          place: "Gothenburg",
        }),
      ],
      note: null,
    });
    const runStep = setup();
    await userEvent.type(screen.getByLabelText("drop.paste"), "ferry mail");
    await userEvent.click(screen.getByRole("button", { name: "drop.read" }));
    await screen.findByText("ferryReview.planned");
    expect(screen.getByText("ferryReview.removeNight")).toBeInTheDocument();
    expect(screen.getByText(/22:15/)).toBeInTheDocument();
    expect(runStep).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "ferryReview.confirm" }));
    await waitFor(() => expect(runStep).toHaveBeenCalledTimes(1));
    const [step, label] = runStep.mock.calls[0];
    expect(step.ops[1]).toMatchObject({ collection: "stages", value: { id: "g1", mode: "ferry" } });
    expect(label).toContain("drop.assigned:Ticket");
    expect(await screen.findByText("drop.done")).toBeInTheDocument();
  });

  it("shows why the port cannot be reached in time and prevents assignment", async () => {
    mocks.read.mockResolvedValue({
      drafts: [
        draft({
          kind: "ferry",
          day: "2026-05-02",
          arrivalDay: "2026-05-03",
          originPlace: "Kiel",
          place: "Gothenburg",
        }),
      ],
      note: null,
    });
    const runStep = setup();
    await userEvent.type(screen.getByLabelText("drop.paste"), "ferry mail");
    await userEvent.click(screen.getByRole("button", { name: "drop.read" }));
    expect(await screen.findByText("ferryReview.late:Kiel")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ferryReview.confirm" })).toBeDisabled();
    expect(runStep).not.toHaveBeenCalled();
  });

  it("asks when only the day fits, and Yes assigns", async () => {
    mocks.read.mockResolvedValue({
      drafts: [draft({ kind: "hotel", day: "2026-05-04" })],
      note: null,
    });
    const runStep = setup();
    await userEvent.type(screen.getByLabelText("drop.paste"), "hotel mail");
    await userEvent.click(screen.getByRole("button", { name: "drop.read" }));
    expect(await screen.findByText(/^drop.ask:/)).toBeInTheDocument();
    expect(runStep).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "drop.yes" }));
    await waitFor(() => expect(runStep).toHaveBeenCalledTimes(1));
    expect(runStep.mock.calls[0][0].ops[1]).toMatchObject({
      collection: "stations",
      value: { id: "c", night: { kind: "booked", bookingId: "new" } },
    });
  });

  it("creates a booked night for a stay that fits nowhere", async () => {
    mocks.read.mockResolvedValue({
      drafts: [draft({ kind: "hotel", day: "2026-05-09", endDay: "2026-05-11", place: "Bergen" })],
      note: null,
    });
    mocks.named.mockResolvedValue({
      name: "Bergen",
      lat: 60.39,
      lon: 5.32,
      country: "NO",
      zone: "Europe/Oslo",
      ref: null,
    });
    const runStep = setup();
    await userEvent.type(screen.getByLabelText("drop.paste"), "hotel mail");
    await userEvent.click(screen.getByRole("button", { name: "drop.read" }));
    expect(await screen.findByText("drop.none")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "drop.create" }));
    await waitFor(() => expect(runStep).toHaveBeenCalledTimes(1));
    const [step, label] = runStep.mock.calls[0];
    expect(step.ops[0]).toMatchObject({ collection: "bookings", value: { id: "new" } });
    expect(step.ops).toContainEqual(
      expect.objectContaining({
        collection: "stations",
        value: expect.objectContaining({
          title: "Bergen",
          nights: 2,
          night: { kind: "booked", bookingId: "new" },
        }),
      })
    );
    expect(label).toBe("drop.created:Bergen");
  });

  it("says when the stay's place is unknown or the search failed, and writes nothing", async () => {
    mocks.read.mockResolvedValue({
      drafts: [draft({ kind: "hotel", day: "2026-05-09", place: "Nowhere" })],
      note: null,
    });
    mocks.named.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("down"));
    const runStep = setup();
    await userEvent.type(screen.getByLabelText("drop.paste"), "hotel mail");
    await userEvent.click(screen.getByRole("button", { name: "drop.read" }));
    await userEvent.click(await screen.findByRole("button", { name: "drop.create" }));
    expect(await screen.findByText("drop.noPlace:Nowhere")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "drop.create" }));
    expect(await screen.findByText("drop.placeFailed")).toBeInTheDocument();
    expect(runStep).not.toHaveBeenCalled();
  });

  it("refuses a new night past the trip's end and writes nothing", async () => {
    mocks.read.mockResolvedValue({
      drafts: [draft({ kind: "hotel", day: "2026-05-11", endDay: "2026-05-14", place: "Bergen" })],
      note: null,
    });
    mocks.named.mockResolvedValue({
      name: "Bergen",
      lat: 60.39,
      lon: 5.32,
      country: "NO",
      zone: null,
      ref: null,
    });
    const runStep = setup();
    await userEvent.type(screen.getByLabelText("drop.paste"), "hotel mail");
    await userEvent.click(screen.getByRole("button", { name: "drop.read" }));
    await userEvent.click(await screen.findByRole("button", { name: "drop.create" }));
    expect(await screen.findByText("drop.pastEnd:2026-05-12")).toBeInTheDocument();
    expect(runStep).not.toHaveBeenCalled();
  });

  it("says when nothing was read and stays open", async () => {
    mocks.read.mockResolvedValue({ drafts: [], note: null });
    setup();
    await userEvent.type(screen.getByLabelText("drop.paste"), "nothing");
    await userEvent.click(screen.getByRole("button", { name: "drop.read" }));
    expect(await screen.findByText("drop.nothing")).toBeInTheDocument();
  });
});
