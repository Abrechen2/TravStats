import type { DbTransaction } from "../../db";

/**
 * Zone completion (spec 2026-12-11-zone-completeness, job 2) — the shapes every domain module
 * shares.
 *
 * A row is CLASSIFIED before anything is proposed for it (council + review, 2026-12-11): a zone
 * attached to a real instant changes its local reading only if the row was misclassified, so a
 * zone is written only where the row's meaning is proven. Everything else is reported (never
 * written) or asked per entry.
 */

export const ZONE_COMPLETION_DOMAINS = [
  "flights",
  "lodging_stays",
  "place_visits",
  "cruise_stops",
  "cruises",
  "trip_stops",
] as const;
export type ZoneCompletionDomain = (typeof ZONE_COMPLETION_DOMAINS)[number];

/** What the stored time means — decided before a zone is proposed. */
export type Classification =
  /** A real UTC instant; the zone only names the place's clock. */
  | "real_instant"
  /** A wall clock in a legacy column the schema documents as such; the instant is rebuilt from it. */
  | "wall_clock"
  /** A calendar day; the zone does not move it. */
  | "date_only"
  /** A flight tagged LEGACY_FAKE_UTC: the tag is unreliable, so it is never converted. */
  | "legacy_fake_utc"
  /** Nothing proves what the stored time means. */
  | "unknown"
  /** The entry has no place a zone could come from. */
  | "no_place"
  /** No time at all: the zone moves no reading. */
  | "no_time";

export type ZoneCompletionAction = "write" | "report" | "ask";

export type ZoneCompletionException =
  /** A typed wall clock the zone skipped (spring forward). Reported, never written. */
  | "dst_gap"
  /** A wall clock that happened twice; written as the earlier occurrence (ADR 0002 Q5), logged. */
  | "repeated_hour"
  /** Catalogue and coordinates, or the coordinates and their neighbourhood, disagree on the clock. */
  | "border_conflict"
  /** The row's columns contradict each other (the instant does not show the stored wall clock). */
  | "classification_conflict"
  | "legacy_fake_utc"
  | "date_only"
  | "semantics_unknown"
  /** A legacy day anchor between 10:00 and 11:59 UTC names no day for sure. */
  | "day_anchor_ambiguous"
  /** No position, an unresolved port, or a point with no zone. */
  | "no_place"
  /** A place visit with no instant: it keeps precision `unknown` (ADR 0002 Q4). */
  | "no_instant"
  /** A sea day keeps the ship's clock and has no zone by design. */
  | "sea_day";

/** A JSON-safe value of a column: instants as ISO strings. */
export type ColumnValue = string | number | boolean | null;
export type Columns = Record<string, ColumnValue>;

export interface Sample {
  /** What the stored values say the local reading is, before the apply. */
  before: string | null;
  /** The local reading the proposal produces. */
  after: string | null;
}

/** One entry (or one end of it) as the dry run judged it. */
export interface Candidate {
  domain: ZoneCompletionDomain;
  rowId: string;
  part: string;
  userId: string;
  classification: Classification;
  action: ZoneCompletionAction;
  exception: ZoneCompletionException | null;
  zone: string | null;
  zoneSource: "catalogue" | "coordinates" | "chosen" | null;
  candidates: string[];
  /** The witness columns the row hash is taken over. */
  snapshot: Columns;
  /** The touched columns now. */
  before: Columns;
  /** The values to write; null unless `action` is write (or ask with candidates). */
  proposal: Columns | null;
  sample: Sample | null;
  days: string[];
  link: string | null;
  /** What the account may pick for an entry the job does not decide (owner, 2026-12-12). */
  options?: ChoiceOption[];
  /** The facts the card shows beside the options (a legacy-tagged flight's two readings). */
  evidence?: Record<string, unknown> | null;
}

/** One pickable answer for an `ask` entry; picking it turns the entry into this write. */
export interface ChoiceOption {
  /** Stable within the entry: `zone:<zone>`, `zone:<zone>|gap:<earlier|later>`, `reading:<…>`. */
  key: string;
  zone: string;
  gap: "earlier" | "later" | null;
  /** For a legacy-tagged flight: which reading of the stored value is true. */
  reading?: "wall" | "utc";
  /**
   * For a wall reading in the repeated autumn hour: which occurrence of the clock it writes
   * (forgejo#446 finding 5). Absent where the clock happened once.
   */
  fold?: "earlier" | "later";
  values: Columns;
  sample: Sample | null;
}

/** The judgement of one row, forced onto a zone (and a gap choice) the account may pick. */
export interface JudgeOpts {
  zone?: string;
  gap?: "earlier" | "later";
}

/**
 * How the apply and the undo reach one domain's rows. `snapshot` re-reads the witness columns
 * with the same select and mapping the dry run used, so the hashes compare like for like.
 */
export interface DomainWriter {
  snapshot(tx: DbTransaction, rowId: string, part: string): Promise<Columns | null>;
  /** Writes `values` only where the zone column of `part` is still null; returns the row count. */
  apply(tx: DbTransaction, rowId: string, part: string, values: Columns): Promise<number>;
  /** Restores `before` only where the zone column still holds `zone`; returns the row count. */
  restore(
    tx: DbTransaction,
    rowId: string,
    part: string,
    before: Columns,
    zone: string
  ): Promise<number>;
  /** Whether a touched dirty-day projection needs an explicit mark (no Prisma hook covers it). */
  marksDaysItself: boolean;
}
