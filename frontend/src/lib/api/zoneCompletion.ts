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

export interface ZoneCardRow {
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
  async confirm(runId: string, token: string): Promise<void> {
    await api.post(`/zone-completion/runs/${encodeURIComponent(runId)}/confirm`, { token });
  },
  async undo(runId: string): Promise<void> {
    await api.post(`/zone-completion/runs/${encodeURIComponent(runId)}/undo`);
  },
};
