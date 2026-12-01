import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

import MailImportResultsSection from "../MailImportResultsSection";
import { mailIntakeApi } from "../../../lib/api/mailIntake";
import { mailImportResultsApi, type MailImportResult } from "../../../lib/api/mailImportResults";

vi.mock("../../../lib/api/mailIntake", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api/mailIntake")>();
  return { ...actual, mailIntakeApi: { status: vi.fn() } };
});
vi.mock("../../../lib/api/mailImportResults", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api/mailImportResults")>();
  return {
    ...actual,
    mailImportResultsApi: {
      start: vi.fn(),
      runResults: vi.fn(),
      open: vi.fn(),
      act: vi.fn(),
      retry: vi.fn(),
      undo: vi.fn(),
      mail: vi.fn(),
    },
  };
});

const result = (over: Partial<MailImportResult>): MailImportResult => ({
  resultId: "r1",
  runId: null,
  mailId: "m1",
  subject: "Ihre Buchung",
  from: "a@air.example",
  receivedAt: null,
  state: "new",
  kind: "flight",
  provider: "Test Air",
  startDate: "2027-03-10",
  endDate: null,
  label: "MUC → VIE",
  bookingReference: "ABC123",
  existingEntry: null,
  candidates: [],
  suggestedTrips: [],
  allowedActions: ["create", "assign", "dismiss"],
  error: null,
  change: null,
  resolution: null,
  ...over,
});

const api = vi.mocked(mailImportResultsApi);

describe("MailImportResultsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(mailIntakeApi.status).mockResolvedValue({ source: { id: "s" } } as never);
  });

  it("offers exactly the actions the server allows for a result", async () => {
    api.open.mockResolvedValue({ items: [result({})], unevaluatedCount: null });
    render(<MailImportResultsSection />);
    expect(await screen.findByText("mailIntake:results.states.new")).toBeTruthy();
    expect(screen.getByRole("button", { name: "mailIntake:results.actions.create" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "mailIntake:results.actions.attach" })).toBeNull();
  });

  it("says when the booking is already recorded instead of failing silently", async () => {
    api.open.mockResolvedValue({ items: [result({})], unevaluatedCount: null });
    api.act.mockRejectedValue({
      isAxiosError: true,
      response: { status: 409, data: { code: "ALREADY_RECORDED" } },
    });
    render(<MailImportResultsSection />);
    fireEvent.click(
      await screen.findByRole("button", { name: "mailIntake:results.actions.create" })
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "mailIntake:results.errors.ALREADY_RECORDED"
    );
  });

  it("runs Alle auswerten, shows progress and an auto-attached result with its undo", async () => {
    api.open.mockResolvedValue({ items: [], unevaluatedCount: null });
    api.start.mockResolvedValue({ jobId: "j1", total: 1 });
    api.runResults.mockResolvedValue({
      run: { jobId: "j1", status: "succeeded", done: 1, total: 1, error: null },
      items: [
        result({
          state: "recorded",
          allowedActions: [],
          resolution: { action: "attach", auto: true, entry: null, undoToken: "u1" },
        }),
      ],
      nextCursor: null,
    });
    api.undo.mockResolvedValue(result({}));
    render(<MailImportResultsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "mailIntake:results.evaluateAll" }));
    expect(await screen.findByText("mailIntake:results.progress")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "mailIntake:results.undo" }));
    await waitFor(() => expect(api.undo).toHaveBeenCalledWith("u1"));
  });

  it("renders nothing on an account without a mailbox and no results", async () => {
    vi.mocked(mailIntakeApi.status).mockResolvedValue({ source: null } as never);
    api.open.mockResolvedValue({ items: [], unevaluatedCount: null });
    const { container } = render(<MailImportResultsSection />);
    await waitFor(() => expect(api.open).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("reads a finished run to its last page, so no auto-attached result loses its undo", async () => {
    api.open.mockResolvedValue({ items: [], unevaluatedCount: null });
    api.start.mockResolvedValue({ jobId: "j1", total: 51 });
    const done = { jobId: "j1", status: "succeeded" as const, done: 51, total: 51, error: null };
    const fill = Array.from({ length: 50 }, (_, i) => result({ resultId: `p${i}` }));
    const last = result({
      resultId: "last",
      state: "recorded",
      allowedActions: [],
      resolution: { action: "attach", auto: true, entry: null, undoToken: "u-last" },
    });
    api.runResults
      .mockResolvedValueOnce({ run: done, items: fill, nextCursor: "c1" })
      .mockResolvedValueOnce({ run: done, items: [last], nextCursor: "c2" });
    render(<MailImportResultsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "mailIntake:results.evaluateAll" }));
    expect(await screen.findByRole("button", { name: "mailIntake:results.undo" })).toBeTruthy();
    expect(api.runResults).toHaveBeenLastCalledWith("j1", "c1");
  });

  it("counts only the unevaluated mails on 'Alle auswerten', never the resolved ones", async () => {
    api.open.mockResolvedValue({ items: [result({})], unevaluatedCount: 3 });
    render(<MailImportResultsSection />);
    expect(
      await screen.findByRole("button", { name: "mailIntake:results.evaluateAllCount" })
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "mailIntake:results.evaluateAll" })).toBeNull();
  });

  it("groups already-recorded rows into a closed 'Erledigt' group", async () => {
    api.open.mockResolvedValue({
      items: [
        result({ resultId: "n1" }),
        result({ resultId: "rec", state: "recorded", allowedActions: [], label: "EGYPTAIR" }),
      ],
      unevaluatedCount: null,
    });
    render(<MailImportResultsSection />);
    const group = await screen.findByTestId("mail-results-done");
    expect(group.tagName).toBe("DETAILS");
    expect((group as HTMLDetailsElement).open).toBe(false);
    expect(group.textContent).toContain("EGYPTAIR");
    expect(screen.getAllByTestId("mail-result")).toHaveLength(2);
    // The open row is not inside the group.
    expect(group.querySelectorAll('[data-testid="mail-result"]')).toHaveLength(1);
  });

  it("opens an overlay with the mail in a sandboxed frame, the read fields and the actions", async () => {
    api.open.mockResolvedValue({
      items: [result({ payload: { flights: [{ price: 99, currency: "EUR" }] } })],
      unevaluatedCount: null,
    });
    api.mail.mockResolvedValue({
      subject: "Ihre Buchung",
      from: "a@air.example",
      date: "2027-03-01T10:00:00.000Z",
      text: "plain",
      html: "<p>Hallo Flug</p>",
    });
    api.act.mockResolvedValue({ result: result({}), entry: null, undoToken: null });
    render(<MailImportResultsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "mailIntake:results.overlay.open" }));
    const overlay = await screen.findByRole("dialog");
    expect(api.mail).toHaveBeenCalledWith("r1");
    const frame = await waitFor(() => {
      const f = overlay.querySelector("iframe");
      expect(f).not.toBeNull();
      return f as HTMLIFrameElement;
    });
    // The mail gets about two thirds of a nearly full-width dialog (the 1100 px / equal-columns
    // layout cut wide booking mails).
    const grid = frame.closest("section")!.parentElement as HTMLElement;
    expect(grid.style.gridTemplateColumns).toBe("minmax(0, 2.1fr) minmax(min(100%, 280px), 1fr)");
    expect(overlay.style.getPropertyValue("--ts-dialog-max")).toBe("min(1400px, 96vw)");
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toBe("<p>Hallo Flug</p>");
    expect(overlay.textContent).toContain("ABC123");
    expect(overlay.textContent).toContain("99 EUR");
    const create = overlay.querySelector("button.btn-primary") as HTMLButtonElement;
    fireEvent.click(create);
    await waitFor(() => expect(api.act).toHaveBeenCalledWith("r1", "create", {}));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows plain text when the mail has no html and keeps a load error visible", async () => {
    api.open.mockResolvedValue({ items: [result({})], unevaluatedCount: null });
    api.mail.mockResolvedValueOnce({ subject: null, from: null, date: null, text: "nur text" });
    render(<MailImportResultsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "mailIntake:results.overlay.open" }));
    expect((await screen.findByTestId("mail-text")).textContent).toBe("nur text");
    fireEvent.click(screen.getAllByRole("button", { name: "common:buttons.close" })[0]);
    api.mail.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { code: "MAIL_DOCUMENT_GONE" } },
    });
    fireEvent.click(await screen.findByRole("button", { name: "mailIntake:results.overlay.open" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "mailIntake:results.overlay.mailGone"
    );
  });
});
