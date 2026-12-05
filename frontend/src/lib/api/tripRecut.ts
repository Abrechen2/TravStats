import { api } from "./client";
import { apiErrorCode, apiErrorMachineCode } from "../apiError";

/**
 * Re-cutting a trip's days on the traveller's own calendar (ADR 0004, plan §8): a trip that
 * began before the account's cutover keeps its old day cut until the owner re-cuts it. The
 * server answers a dry run first (a diff and a fingerprint of what it read), applies only
 * against that fingerprint, and can undo.
 */
export interface RecutWindow {
  fromAt: string;
  untilAt: string;
  zone: string;
}

export interface RecutCount {
  old: number;
  new: number;
}

export interface RecutDate {
  date: string;
  oldWindows: RecutWindow[];
  newWindows: RecutWindow[];
  stops?: RecutCount;
  legs?: RecutCount;
  km?: RecutCount;
  countryDays?: RecutCount;
  /** Day overrides that now meet a different window. */
  overrides?: number;
}

export interface RecutPreview {
  /** Dates whose cut would change; 0 = nothing to do, no row is written. */
  changed: number;
  fingerprint: string;
  dates: RecutDate[];
  /** Dawarich rows that stay on UTC dates. */
  dawarichUtcRows?: number;
}

export const tripRecutApi = {
  preview: async (tripId: string): Promise<RecutPreview> =>
    (
      await api.post<RecutPreview>(`/trips/${tripId}/day-rule/recut`, {
        dryRun: true,
      })
    ).data,
  apply: async (tripId: string, fingerprint: string): Promise<{ changed: number }> =>
    (
      await api.post<{ changed: number }>(`/trips/${tripId}/day-rule/recut`, {
        dryRun: false,
        fingerprint,
      })
    ).data,
  undo: async (tripId: string): Promise<void> => {
    await api.delete(`/trips/${tripId}/day-rule/recut`);
  },
};

/**
 * The `trips:` key for a failed re-cut call. The stale preview (409) is its own sentence,
 * because the user's next step differs: look again. Never the server's prose, never a code.
 */
export function recutErrorKey(err: unknown): string {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  const code = apiErrorMachineCode(err) ?? apiErrorCode(err);
  if (status === 409 || code === "RECUT_STALE") return "trips:recut.errors.stale";
  if (status === 404) return "trips:recut.errors.notFound";
  if (status === 403) return "trips:recut.errors.forbidden";
  if (status === 429) return "trips:recut.errors.rateLimited";
  return (err as { response?: unknown } | null)?.response
    ? "trips:recut.errors.generic"
    : "trips:recut.errors.network";
}
