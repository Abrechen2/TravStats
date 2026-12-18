import type { NewEntryDomain } from "../../lib/api/documents";
import type { ImportDocument } from "../import/documentHandoff";

/**
 * A proposal's mail on its way from the inbox to the import dialog of its
 * domain (forgejo#313). Travels as router state to `/dashboard`, where
 * `DashboardLayout` opens the dialog with the mail already dropped into it.
 */
export interface MailIntakeHandoff {
  /** The proposal, so the original mail can be filed with what the user creates from it. */
  messageId: string;
  /** The kept .eml Document: filed by this exact id in the request that creates the entry. */
  documentId: string;
  /** When the user opened it; entries created from then on came from this mail. */
  openedAt: string;
  domain: NewEntryDomain;
  document: ImportDocument;
}

const OPENABLE: readonly NewEntryDomain[] = ["flight", "cruise", "lodging", "rail", "rental"];

/** The dialog that can take a mail of this domain, or null (package, place, bus, ferry). */
export function openableDomain(domain: string | null): NewEntryDomain | null {
  return OPENABLE.find((d) => d === domain) ?? null;
}

export function mailIntakeHandoffOf(state: unknown): MailIntakeHandoff | null {
  const handoff = (state as { mailIntakeHandoff?: unknown } | null)?.mailIntakeHandoff;
  if (typeof handoff !== "object" || handoff === null) return null;
  const { domain, document, documentId, messageId, openedAt } = handoff as {
    domain?: unknown;
    documentId?: unknown;
    document?: unknown;
    messageId?: unknown;
    openedAt?: unknown;
  };
  const target = openableDomain(typeof domain === "string" ? domain : null);
  const file = (document as { kind?: unknown; file?: unknown } | null)?.file;
  return target &&
    typeof messageId === "string" &&
    typeof documentId === "string" &&
    typeof openedAt === "string" &&
    (document as { kind?: unknown }).kind === "file" &&
    file instanceof File
    ? { messageId, documentId, openedAt, domain: target, document: document as ImportDocument }
    : null;
}
