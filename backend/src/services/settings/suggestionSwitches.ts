import { z } from "zod";
import { prisma } from "../../db";
import type { Prisma } from "../../prisma";

/**
 * The inbox suggestion switches (forgejo#306): whether this account is offered
 * trip suggestions and Dawarich stay suggestions at all.
 *
 * A switch that is off stops the WORK, not just the display: the trip engine
 * does not run and the stay scan neither reserves nor fetches a Dawarich point.
 * Hiding a tab while the server kept computing would have kept the cost and
 * the outbound calls the user just turned off.
 *
 * Nothing is deleted on the way out. `TripSuggestionDecision` rows, rejected
 * stays and accepted trips stay where they are, so switching back on resumes
 * from the decisions already made — a dismissed stay stays dismissed.
 *
 * Stored as flat columns on `UserSettings` (like `autoCreateTrips`); the API
 * nests them as `tripSuggestions.enabled` and `staySuggestions.*`, the shape
 * `autoUpdate` and `historicalEnrichment` already use.
 *
 * `tripRecording.enabled` (forgejo#316) rides along in the same plumbing: not
 * an inbox switch, but the same kind of thing — off stops the work (an upload
 * is refused, nothing stored) and keeps what is already there.
 *
 * `travPlan.enabled` (owner, 2026-10-27) too: TravPlan for this account, switched
 * like a domain. Off refuses the planning paths (`services/travplan/availability.ts`)
 * and keeps every plan. Default off, like every domain but flights.
 */

/**
 * Per-purpose switches inside the master (spec 2026-12-01-trip-suggestions-by-purpose).
 * Sent whole: a PUT replaces the stored object. `requireEvidence`: a business card
 * needs a calendar event or a plugin visit behind it.
 */
export const tripSuggestionPurposesSchema = z
  .object({
    business: z.object({ enabled: z.boolean(), requireEvidence: z.boolean() }).strict(),
    private: z.object({ enabled: z.boolean() }).strict(),
  })
  .strict();
export type TripSuggestionPurposes = z.infer<typeof tripSuggestionPurposesSchema>;

/** What a NULL column (a new account) reads as: both purposes off, nothing turns on by itself. */
export const PURPOSES_OFF: TripSuggestionPurposes = {
  business: { enabled: false, requireEvidence: false },
  private: { enabled: false },
};

/** The stored column, read; anything unreadable is NULL, which is both off. */
export function readPurposes(value: unknown): TripSuggestionPurposes {
  const parsed = tripSuggestionPurposesSchema.safeParse(value);
  return parsed.success ? parsed.data : PURPOSES_OFF;
}

export const tripSuggestionsSettingsSchema = z
  .object({
    enabled: z.boolean(),
    /** Days after a dismissal during which nothing over the same days is asked (v2). */
    quietDays: z.number().int().min(0).max(90),
    /** No suggestion about days before this one (`YYYY-MM-DD`); null lifts the cut-off. */
    notBefore: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((v) => {
        const day = new Date(`${v}T00:00:00Z`);
        return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(v);
      }, "not a calendar day")
      .nullable(),
    purposes: tripSuggestionPurposesSchema,
  })
  .partial()
  .strict();

export const staySuggestionsSettingsSchema = z
  .object({
    enabled: z.boolean(),
    /**
     * Immich photos as evidence for which place a stay was at, read by the
     * stay place identification of forgejo#305 (`dawarich/stays/identity.ts`).
     * It only ever applies where the account has an Immich connection.
     */
    immichEvidence: z.boolean(),
    /**
     * An LLM classifies a stay's place (forgejo#305, `dawarich/stays/placeType.ts`).
     * Off by default; a cloud provider additionally needs the instance's own
     * consent for that slot — this switch never stands in for it.
     */
    llmPlaceClassification: z.boolean(),
  })
  .partial()
  .strict();

export { tripRecordingSettingsSchema } from "../../schemas/tripRecording";
/**
 * `ai` / `weather` (settings v3 `planai` / `planwx`): per account, on by default, and only
 * meaningful while `enabled` is. Off refuses the AI proposal (`PLAN_AI_USER_DISABLED`) and the
 * forecast refresh (`PLAN_WEATHER_USER_DISABLED`) and keeps every stored proposal and forecast.
 */
export const travPlanSettingsSchema = z
  .object({ enabled: z.boolean(), ai: z.boolean(), weather: z.boolean() })
  .partial()
  .strict();
/**
 * `journeySuggestions.enabled` (owner, 2026-12-03): whether the inbox asks what a day segment
 * was. Default OFF for every account — an unanswered segment is inferred instead (car; train on
 * a rail-speed profile), see `services/travtrack/legs/inferMode.ts`. Off stops the work (no new
 * question is created) and hides the open ones everywhere; nothing is deleted.
 */
export const journeySuggestionsSettingsSchema = z
  .object({ enabled: z.boolean() })
  .partial()
  .strict();
type JourneySuggestionsPatch = z.infer<typeof journeySuggestionsSettingsSchema>;
type TripRecordingPatch = { enabled?: boolean };
type TravPlanPatch = z.infer<typeof travPlanSettingsSchema>;
type TripSuggestionsPatch = z.infer<typeof tripSuggestionsSettingsSchema>;
type StaySuggestionsPatch = z.infer<typeof staySuggestionsSettingsSchema>;

/** The columns behind the switches, as Prisma selects them. */
export const SUGGESTION_SWITCH_SELECT = {
  tripSuggestionsEnabled: true,
  tripSuggestionQuietDays: true,
  tripSuggestionNotBefore: true,
  tripSuggestionPurposes: true,
  staySuggestionsEnabled: true,
  staySuggestionsImmichEvidence: true,
  staySuggestionsLlmPlaceClassification: true,
  tripRecordingEnabled: true,
  journeySuggestionsEnabled: true,
  travPlanEnabled: true,
  travPlanAiEnabled: true,
  travPlanWeatherEnabled: true,
} as const;

export interface SuggestionSwitchColumns {
  tripSuggestionsEnabled: boolean;
  tripSuggestionQuietDays: number;
  tripSuggestionNotBefore: Date | null;
  /** JSON column; read through `readPurposes`. */
  tripSuggestionPurposes: unknown;
  staySuggestionsEnabled: boolean;
  staySuggestionsImmichEvidence: boolean;
  staySuggestionsLlmPlaceClassification: boolean;
  tripRecordingEnabled: boolean;
  journeySuggestionsEnabled: boolean;
  travPlanEnabled: boolean;
  travPlanAiEnabled: boolean;
  travPlanWeatherEnabled: boolean;
}

/** The column defaults — what an account without a settings row is answered with. */
export const SUGGESTION_SWITCH_DEFAULTS: SuggestionSwitchColumns = {
  tripSuggestionsEnabled: true,
  tripSuggestionQuietDays: 14,
  tripSuggestionNotBefore: null,
  tripSuggestionPurposes: null,
  staySuggestionsEnabled: true,
  staySuggestionsImmichEvidence: true,
  staySuggestionsLlmPlaceClassification: false,
  tripRecordingEnabled: true,
  journeySuggestionsEnabled: false,
  travPlanEnabled: false,
  travPlanAiEnabled: true,
  travPlanWeatherEnabled: true,
};

export interface SuggestionSwitchesView {
  tripSuggestions: {
    enabled: boolean;
    quietDays: number;
    notBefore: string | null;
    purposes: TripSuggestionPurposes;
  };
  staySuggestions: { enabled: boolean; immichEvidence: boolean; llmPlaceClassification: boolean };
  /** Whether the server stores the Companion's trip positions (forgejo#316). */
  tripRecording: { enabled: boolean };
  /** Whether the inbox asks what a day segment was; off = inferred (owner, 2026-12-03). */
  journeySuggestions: { enabled: boolean };
  /** Whether this account uses TravPlan (owner, 2026-10-27). */
  travPlan: { enabled: boolean; ai: boolean; weather: boolean };
}

export function suggestionSwitchesView(record: SuggestionSwitchColumns): SuggestionSwitchesView {
  return {
    tripSuggestions: {
      enabled: record.tripSuggestionsEnabled,
      quietDays: record.tripSuggestionQuietDays,
      notBefore: record.tripSuggestionNotBefore?.toISOString().slice(0, 10) ?? null,
      purposes: readPurposes(record.tripSuggestionPurposes),
    },
    staySuggestions: {
      enabled: record.staySuggestionsEnabled,
      immichEvidence: record.staySuggestionsImmichEvidence,
      llmPlaceClassification: record.staySuggestionsLlmPlaceClassification,
    },
    tripRecording: { enabled: record.tripRecordingEnabled },
    journeySuggestions: { enabled: record.journeySuggestionsEnabled },
    travPlan: {
      enabled: record.travPlanEnabled,
      ai: record.travPlanAiEnabled,
      weather: record.travPlanWeatherEnabled,
    },
  };
}

export type SuggestionSwitchUpdate = Omit<
  Partial<SuggestionSwitchColumns>,
  "tripSuggestionPurposes"
> & { tripSuggestionPurposes?: Prisma.InputJsonValue };

/** Only the keys a PUT named; an absent key leaves its column alone. */
export function suggestionSwitchesUpdate(
  trip: TripSuggestionsPatch | undefined,
  stay: StaySuggestionsPatch | undefined,
  recording?: TripRecordingPatch,
  travPlan?: TravPlanPatch,
  journey?: JourneySuggestionsPatch
): SuggestionSwitchUpdate {
  return {
    ...(journey?.enabled !== undefined ? { journeySuggestionsEnabled: journey.enabled } : {}),
    ...(travPlan?.enabled !== undefined ? { travPlanEnabled: travPlan.enabled } : {}),
    ...(travPlan?.ai !== undefined ? { travPlanAiEnabled: travPlan.ai } : {}),
    ...(travPlan?.weather !== undefined ? { travPlanWeatherEnabled: travPlan.weather } : {}),
    ...(recording?.enabled !== undefined ? { tripRecordingEnabled: recording.enabled } : {}),
    ...(trip?.enabled !== undefined ? { tripSuggestionsEnabled: trip.enabled } : {}),
    ...(trip?.quietDays !== undefined ? { tripSuggestionQuietDays: trip.quietDays } : {}),
    ...(trip?.notBefore !== undefined
      ? {
          tripSuggestionNotBefore:
            trip.notBefore === null ? null : new Date(`${trip.notBefore}T00:00:00Z`),
        }
      : {}),
    ...(trip?.purposes !== undefined
      ? { tripSuggestionPurposes: trip.purposes as unknown as Prisma.InputJsonValue }
      : {}),
    ...(stay?.enabled !== undefined ? { staySuggestionsEnabled: stay.enabled } : {}),
    ...(stay?.immichEvidence !== undefined
      ? { staySuggestionsImmichEvidence: stay.immichEvidence }
      : {}),
    ...(stay?.llmPlaceClassification !== undefined
      ? { staySuggestionsLlmPlaceClassification: stay.llmPlaceClassification }
      : {}),
  };
}

export async function readSuggestionSwitches(userId: string): Promise<SuggestionSwitchColumns> {
  const row = await prisma.userSettings.findUnique({
    where: { userId },
    select: SUGGESTION_SWITCH_SELECT,
  });
  return row ?? SUGGESTION_SWITCH_DEFAULTS;
}

export async function tripSuggestionsEnabled(userId: string): Promise<boolean> {
  return (await readSuggestionSwitches(userId)).tripSuggestionsEnabled;
}

export async function staySuggestionsEnabled(userId: string): Promise<boolean> {
  return (await readSuggestionSwitches(userId)).staySuggestionsEnabled;
}

export async function tripRecordingEnabled(userId: string): Promise<boolean> {
  return (await readSuggestionSwitches(userId)).tripRecordingEnabled;
}

export async function journeySuggestionsEnabled(userId: string): Promise<boolean> {
  return (await readSuggestionSwitches(userId)).journeySuggestionsEnabled;
}
