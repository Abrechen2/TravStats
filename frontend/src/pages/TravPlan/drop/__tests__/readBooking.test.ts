import { describe, it, expect, vi, beforeEach } from "vitest";
import { planFixture } from "../../__tests__/planFixture";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  preview: vi.fn(),
  upload: vi.fn(),
}));
vi.mock("../../../../lib/api/client", () => ({ parserApi: { post: mocks.post } }));
vi.mock("../../../../lib/api/ferry", () => ({ ferryApi: { ticketPreview: mocks.preview } }));
vi.mock("../../../../lib/api/documents", () => ({ documentsApi: { upload: mocks.upload } }));

import { readBooking, MAX_FILE_BYTES } from "../readBooking";

const plan = planFixture("trip-1");
const flight = {
  domain: "flight",
  flights: [{ depIata: "MUC", arrIata: "CTA", departureDate: "2026-06-02" }],
};
const base = { file: null, text: "", domain: "auto" as const, useAI: false, retain: false, plan };

describe("readBooking", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads pasted text with the plan's headers", async () => {
    mocks.post.mockResolvedValue({ data: flight });
    const read = await readBooking({ ...base, text: "Your flight", useAI: true });
    expect(mocks.post).toHaveBeenCalledWith(
      "/parse-email",
      { emailContent: "Your flight", domain: "auto" },
      { headers: { "X-TravPlan-Trip": plan.tripId, "X-TravPlan-AI": "true" } }
    );
    expect(read.drafts).toHaveLength(1);
    expect(read.drafts[0]).toMatchObject({ kind: "flight", day: "2026-06-02" });
    expect(read.note).toBeNull();
  });

  it("sends a PDF as base64", async () => {
    mocks.post.mockResolvedValue({ data: flight });
    const file = new File(["%PDF"], "ticket.pdf", { type: "application/pdf" });
    await readBooking({ ...base, file });
    expect(mocks.post.mock.calls[0][0]).toBe("/parse-pdf");
    expect(mocks.post.mock.calls[0][1]).toMatchObject({ domain: "auto" });
  });

  it("refuses a file over the limit before sending it", async () => {
    const file = new File(["x"], "big.pdf");
    Object.defineProperty(file, "size", { value: MAX_FILE_BYTES + 1 });
    await expect(readBooking({ ...base, file })).rejects.toThrow("File too large");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("says why a ferry reading found nothing", async () => {
    mocks.preview.mockResolvedValue({ crossings: [], reason: "no_crossing" });
    const read = await readBooking({ ...base, text: "Ticket", domain: "ferry" });
    expect(read.drafts).toEqual([]);
    expect(read.note).toBe("no_crossing");
  });

  it("files a kept document on every booking read from it", async () => {
    mocks.post.mockResolvedValue({ data: flight });
    mocks.upload.mockResolvedValue({ id: "doc-1" });
    const file = new File(["%PDF"], "ticket.pdf");
    const read = await readBooking({ ...base, file, retain: true });
    expect(read.drafts[0].documentIds).toEqual(["doc-1"]);
  });
});
