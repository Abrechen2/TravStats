import type { TravelDocument } from "../../lib/api/documents";
import type {
  PlanCollection,
  PlanMember,
  PlanOperation,
  PlanState,
  PlanView,
} from "../../lib/api/travplan";
import type { EditorState } from "./PlanEditor";
import type { DropTarget } from "./drop/matchBooking";

/** What every planning section reads from the page that owns the plan. */
export interface PlanCtx {
  plan: PlanView;
  state: PlanState;
  busy: boolean;
  prefix: string;
  tripId: string;
  day: string | null;
  setDay: (day: string | null) => void;
  days: string[];
  mutate: (op: PlanOperation) => Promise<boolean>;
  edit: (key: PlanCollection, row?: object, extras?: Partial<EditorState>) => void;
  onError: (e: unknown) => void;
  setPlan: (plan: PlanView) => void;
  documents: TravelDocument[];
  query: string;
  setQuery: (query: string) => void;
  weatherBusy: boolean;
  setWeatherBusy: (busy: boolean) => void;
  suggestions: string[];
  setSuggestions: (suggestions: string[]) => void;
  /** Opens the trip's own settings (name, dates, zone); absent where a section is drawn alone. */
  editTrip?: () => void;
  /** Everyone on the plan the caller may see; just the caller until the roster has loaded. */
  members: PlanMember[];
  /** Several writes as one step with one undo toast; false when it failed and was taken back. */
  runStep?: (
    step: { ops: PlanOperation[]; undo: PlanOperation[] },
    label: string
  ) => Promise<boolean>;
  /** Opens "Buchung ablegen", aimed at a night or journey, with a file already dropped. */
  dropBooking?: (hint: DropTarget | null, file?: File | null) => void;
}

// Only the owner can create a plan. That response predates the per-member
// view and has no self field, while shared reads and writes include it.
export function ownsPlan(plan: PlanView): boolean {
  return plan.self?.isOwner ?? true;
}

const MAX_CALENDAR_DAYS = 366;
const DAY_MS = 864e5;

export function calendarDays(start: string | null, end: string | null): string[] {
  if (!start || !end) return [];
  const days: string[] = [];
  for (
    let d = Date.parse(start);
    d <= Date.parse(end) && days.length < MAX_CALENDAR_DAYS;
    d += DAY_MS
  )
    days.push(new Date(d).toISOString().slice(0, 10));
  return days;
}

export const entryRecord = (row: object) => row as unknown as Record<string, unknown>;

/**
 * Writes that belong together, as one step where the page offers steps (one batch on a server
 * that knows it, so a failure leaves nothing half-written), else one by one, stopping at the
 * first failure.
 */
export async function writeAll(ctx: PlanCtx, ops: PlanOperation[], label: string) {
  if (ctx.runStep) return ctx.runStep({ ops, undo: [] }, label);
  for (const op of ops) if (!(await ctx.mutate(op))) return false;
  return true;
}

export { formatMoney } from "../../lib/format";
