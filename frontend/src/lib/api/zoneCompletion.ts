import { api } from "./client";

/**
 * Zone completion (`/api/v1/zone-completion`, spec 2026-12-11-zone-completeness, job 2).
 * Enveloped. The server judges every entry without a place zone in a dry run; nothing is written
 * until the account confirms the card with the token of exactly the rows it showed.
 */

interface Envelope<T> {
  success: boolean;
  data: T;
}

export interface ZoneCardOption {
  key: string;
  zone: string;
  gap: "earlier" | "later" | null;
  reading: "wall" | "utc" | null;
  sample: { before: string | null; after: string | null } | null;
}

/** One reading of a legacy-tagged flight's stored value. */
export interface LegacyReading {
  dep: string | null;
  arr: string | null;
  hours: number | null;
  plausible: boolean | null;
}

/** What the card shows beside the two readings of a legacy-tagged flight. */
export interface LegacyEvidence {
  zones: { dep: string; arr: string };
  stored: { dep: string | null; arr: string | null };
  km: number | null;
  typicalHours: { min: number; max: number } | null;
  wall: LegacyReading | null;
  wallGap: boolean;
  wallAmbiguous: boolean;
  utc: LegacyReading;
  documents: Array<{ id: string; name: string | null; url: string }>;
}

export interface ZoneCardRow {
  /** The run's row: what a pick names. */
  id: string;
  rowId: string;
  status: string;
  /** `chosen` once written with the account's pick. */
  zoneSource: string | null;
  /** The answers the account may pick; never one by default. */
  options: ZoneCardOption[];
  evidence: Record<string, unknown> | null;
  domain: string;
  part: string;
  classification: string;
  zone: string | null;
  candidates: string[];
  sample: { before: string | null; after: string | null } | null;
  link: string | null;
}

export interface ZoneCompletionCard {
  run: {
    id: string;
    status: string;
    createdAt: string;
    tzdata: string | null;
    resolver: string;
    total: number;
    done: number;
    applied: number;
    skipped: number;
    error: string | null;
  };
  counts: {
    domains: Record<string, { write: number; report: number; ask: number }>;
    exceptions: Record<string, number>;
  };
  confirmToken: string | null;
  samples: ZoneCardRow[];
  sections: Record<string, { count: number; rows: ZoneCardRow[] }>;
}

export const zoneCompletionApi = {
  async card(): Promise<ZoneCompletionCard | null> {
    const res = await api.get<Envelope<ZoneCompletionCard | null>>("/zone-completion/card");
    return res.data.data;
  },
  async dryRun(): Promise<ZoneCompletionCard | null> {
    const res = await api.post<Envelope<ZoneCompletionCard | null>>("/zone-completion/dry-run");
    return res.data.data;
  },
  /** `choices`: run row id → picked answer key; entries without a pick stay as they are. */
  async confirm(runId: string, token: string, choices: Record<string, string> = {}): Promise<void> {
    const body = Object.keys(choices).length > 0 ? { token, choices } : { token };
    await api.post(`/zone-completion/runs/${encodeURIComponent(runId)}/confirm`, body);
  },
  async undo(runId: string): Promise<void> {
    await api.post(`/zone-completion/runs/${encodeURIComponent(runId)}/undo`);
  },
};
