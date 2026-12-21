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
  flight?: { departure: string; arrival: string; minutes: number };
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

/** The flight a row is about: what the account recognises it by. */
export interface FlightRoute {
  flightNumber: string | null;
  dep: { iata: string | null; name: string | null };
  arr: { iata: string | null; name: string | null };
}

/** Why a legacy flight gets its default reading (strongest evidence first). */
export type LegacyBasis =
  "document" | "sibling" | "flightTime" | "batch" | "gap" | "reversed" | "kept";

/** What the card shows for a legacy-tagged flight: route, default and the two readings. */
export interface LegacyEvidence {
  route: FlightRoute;
  /** The answer a confirmation writes when the account does not pick one. */
  defaultKey?: string;
  basis?: LegacyBasis;
  /** No stored fact proves the time (always true for these flights). */
  unverified: boolean;
  /** A hand-typed round time without an arrival: listed only. */
  placeholder?: boolean;
  /** An end has no zone: listed only. */
  noZone?: boolean;
  zones?: { dep: string; arr: string };
  stored?: { dep: string | null; arr: string | null };
  km?: number | null;
  typicalHours?: { min: number; max: number } | null;
  wall?: LegacyReading | null;
  wallGap?: boolean;
  wallAmbiguous?: boolean;
  utc?: LegacyReading;
  documents: Array<{ id: string; name: string | null; url: string }>;
  /** Clocks (`HH:MM`) the filed documents print next to the flight number. */
  documentClocks?: string[];
  /** The documents print clocks, and neither reading gives one of them. */
  documentsContradict?: boolean;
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
  /** Offered entries with a default that the card does not list; a confirmation skips them unless it names them. */
  unseenChoices: number;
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
  async confirm(
    runId: string,
    token: string,
    choices: Record<string, string> = {},
    opts: { includeUnseen?: boolean } = {}
  ): Promise<void> {
    const body = {
      token,
      ...(Object.keys(choices).length > 0 ? { choices } : {}),
      ...(opts.includeUnseen ? { includeUnseen: true } : {}),
    };
    await api.post(`/zone-completion/runs/${encodeURIComponent(runId)}/confirm`, body);
  },
  async undo(runId: string): Promise<void> {
    await api.post(`/zone-completion/runs/${encodeURIComponent(runId)}/undo`);
  },
};
