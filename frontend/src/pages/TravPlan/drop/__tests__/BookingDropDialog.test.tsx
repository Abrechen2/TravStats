import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BookingDropDialog } from "../BookingDropDialog";
import type { PlanCtx } from "../../planContext";
import { routePlan } from "../../route/__tests__/routeFixture";
import type { PlanBooking } from "../../../../lib/api/travplan";

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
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
    runStep,
    onError: vi.fn(),
  } as unknown as PlanCtx;
  render(<BookingDropDialog ctx={ctx} hint={hint} initialFile={null} onClose={vi.fn()} />);
  return runStep;
};

describe("BookingDropDialog", () => {
  beforeEach(() => mocks.read.mockReset());

  it("assigns a clear match on its own and names it", async () => {
    mocks.read.mockResolvedValue({
      drafts: [
        draft({ kind: "ferry", day: "2026-05-03", originPlace: "Kiel", place: "Gothenburg" }),
      ],
      note: null,
    });
    const runStep = setup();
    await userEvent.type(screen.getByLabelText("drop.paste"), "ferry mail");
    await userEvent.click(screen.getByRole("button", { name: "drop.read" }));
    await waitFor(() => expect(runStep).toHaveBeenCalledTimes(1));
    const [step, label] = runStep.mock.calls[0];
    expect(step.ops[1]).toMatchObject({ collection: "stages", value: { id: "g1", mode: "ferry" } });
    expect(label).toContain("drop.assigned:Ticket");
    expect(await screen.findByText("drop.done")).toBeInTheDocument();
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

  it("says when nothing was read and stays open", async () => {
    mocks.read.mockResolvedValue({ drafts: [], note: null });
    setup();
    await userEvent.type(screen.getByLabelText("drop.paste"), "nothing");
    await userEvent.click(screen.getByRole("button", { name: "drop.read" }));
    expect(await screen.findByText("drop.nothing")).toBeInTheDocument();
  });
});
