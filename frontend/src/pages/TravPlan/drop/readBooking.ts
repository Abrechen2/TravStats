import { parserApi } from "../../../lib/api/client";
import { documentsApi } from "../../../lib/api/documents";
import { ferryApi } from "../../../lib/api/ferry";
import type { PlanBooking, PlanView } from "../../../lib/api/travplan";
import { bookingDrafts } from "../bookingDrafts";
import { ferryCandidates } from "../ferryDrafts";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_PASTE_CHARS = 200000;

export interface ReadInput {
  file: File | null;
  text: string;
  /** Detection never answers "ferry" (read only on request): the caller asks for it. */
  domain: "auto" | "ferry";
  useAI: boolean;
  /** Keep the file as a trip document and name it on every booking read from it. */
  retain: boolean;
  plan: PlanView;
}

export interface ReadResult {
  drafts: PlanBooking[];
  /** Why a ferry reading found nothing: the `ferryNone.*` key suffix. */
  note: string | null;
}

const isText = (file: File) => file.name.toLowerCase().endsWith(".txt");
const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });

/**
 * A booking document or pasted text through the TravStats parsers, as plan bookings. The plan's AI
 * choice travels in the TravPlan headers, so the server applies the plan's policy. Transport errors
 * are thrown for the caller to show; "nothing read" is an empty list with its reason.
 */
export async function readBooking(input: ReadInput): Promise<ReadResult> {
  const { file, text, domain, useAI, retain, plan } = input;
  const headers = { "X-TravPlan-Trip": plan.tripId, "X-TravPlan-AI": String(useAI) },
    options = { headers };
  if (file && file.size > MAX_FILE_BYTES) throw new Error("File too large");
  let note: string | null = null;
  let result: unknown;
  const pasted = file ? (isText(file) ? await file.text() : "") : text;
  if (domain === "ferry" && pasted.trim()) {
    // Templates first, then labelled facts and the verified model: the ticket preview.
    const preview = await ferryApi.ticketPreview({ text: pasted }, headers);
    if (!preview.crossings.length) note = preview.reason ?? "nothing";
    result = ferryCandidates(preview);
  } else if (file && isText(file)) {
    result = (await parserApi.post("/parse-email", { emailContent: pasted, domain }, options)).data;
  } else if (file && file.name.toLowerCase().endsWith(".pdf")) {
    const pdfBase64 = await toBase64(file);
    result = (await parserApi.post("/parse-pdf", { pdfBase64, domain }, options)).data;
  } else if (file) {
    const form = new FormData();
    form.append("email", file);
    form.append("domain", domain);
    result = (await parserApi.post("/parse-email-file", form, options)).data;
  } else
    result = (await parserApi.post("/parse-email", { emailContent: text, domain }, options)).data;
  if (domain === "ferry" && !(result as { candidates?: unknown[] }).candidates) {
    const body = result as { tickets?: unknown[]; fallbackCode?: string };
    if (!body.tickets?.length) note = body.fallbackCode ?? "nothing";
    result = ferryCandidates(body);
  }
  const drafts = bookingDrafts(result, plan);
  if (retain && file && drafts.length) {
    const doc = await documentsApi.upload({
      file,
      entry: { type: "trip", id: plan.tripId },
      kind: "booking",
    });
    return { drafts: drafts.map((d) => ({ ...d, documentIds: [doc.id] })), note };
  }
  return { drafts, note };
}
