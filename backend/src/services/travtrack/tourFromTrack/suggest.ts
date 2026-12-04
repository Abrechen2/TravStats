import { haversineKm } from "../../../shared/geo/haversine";
import { localDay } from "../../../shared/time/instant";
import { profileZoneOf } from "../../../shared/time/profileZone";
import { loadHomePeriods } from "../../home/homeStore";
import { confirmedHomes } from "../../locationEvidence/trips/awayPeriods";
import { deriveDay, DAY_POINT_CAP } from "../dayDerivation";
import { PREVIEW_MAX_DAYS } from "../roadtrip/load";
import { withoutBadVertices } from "../drawnFixes";
import { privacyCirclesFor } from "../privacyCircles";
import { dayAfter, midnightOf } from "../range";
import { readSafeTravTrack } from "../readSafe";
import {
  findOutings,
  homeCircle,
  homeReturnAfter,
  openLeave,
  prefillSpan,
  type Fix,
  type Outing,
  type PrefillSpan,
  type SpanSource,
} from "./outings";

/**
 * `GET /travtrack/tour-from-track/suggest` (spec 2026-12-03-tour-from-track):
 * what the "Tour aus Track" dialog opens with — read from the same
 * privacy-safe derivation the day view draws, so a start or an end is never a
 * moment a privacy zone hides. Reads only; the user confirms or moves both.
 */

/** How far "bis nach Hause" looks ahead for the return. */
const DAY_MS = 86_400_000;
export const TO_HOME_MAX_MS = 3 * 86_400_000;

export type SuggestFailure = "noHome" | "noReturnHome" | "noPoints" | "truncated";

export class SuggestError extends Error {
  constructor(readonly reason: SuggestFailure) {
    super(`Tour suggestion failed: ${reason}`);
    this.name = "SuggestError";
  }
}

export type TourVehicleHint = "motorcycle" | null;

export type TourSuggestion = {
  zone: string;
  span: { fromMs: number; untilMs: number } | null;
  source: SpanSource | null;
  /** Every same-day outing from home and back, in time order. */
  outings: Outing[];
  /** Whether a confirmed residence was there to read "home" from. */
  home: boolean;
  /** A privacy zone covers home: the drawn line starts and ends at its edge. */
  privacyCut: boolean;
  /** Preselected in the dialog: a ride from home and back reads as a motorcycle tour. */
  vehicleHint: TourVehicleHint;
  /** A span across a night becomes a roadtrip; one day stays a tour. */
  kind: "tour" | "roadtrip" | null;
  /**
   * The ride left home on this day and no return home was found within the
   * supported two weeks: `span.untilMs` is only the end of the day, for the
   * user to move. False everywhere else.
   */
  openEnded: boolean;
};

const fixesOf = (segments: readonly (readonly [number, number, number, ...unknown[]])[][]) =>
  segments.flat().map(([t, lat, lon]): Fix => ({ t, lat, lon }));

export const kindOfSpan = (span: { fromMs: number; untilMs: number }, zone: string) =>
  localDay(new Date(span.fromMs), zone) === localDay(new Date(span.untilMs - 1), zone)
    ? ("tour" as const)
    : ("roadtrip" as const);

async function homeOn(userId: string, day: string, zone: string, fromMs: number) {
  const homes = confirmedHomes(await loadHomePeriods(userId), zone);
  const at = homes?.at(day) ?? null;
  if (!at) return null;
  const circle = homeCircle(at, await privacyCirclesFor(userId, fromMs));
  return { at, ...circle };
}

/**
 * An outing that leaves home on `day` and does not return the same day: the
 * span starts at the home leave and ends at the next return home within the
 * supported days (a roadtrip), else at the end of the day, `openEnded`.
 * Null when the tapped moment lies inside a same-day outing, or no such leave exists.
 */
async function leaveAcrossNight(
  userId: string,
  fixes: readonly Fix[],
  home: { at: { lat: number; lon: number }; radiusKm: number },
  window: { fromMs: number; untilMs: number },
  aroundMs: number | null,
  closedOutings: readonly { fromMs: number; untilMs: number }[]
) {
  const leave = openLeave(fixes, home.at, home.radiusKm);
  if (!leave) return null;
  // A same-day outing keeps its place (unchanged behaviour): the one tapped, or with no tap any.
  const held =
    aroundMs === null
      ? closedOutings.length > 0
      : closedOutings.some((o) => o.fromMs <= aroundMs && aroundMs <= o.untilMs);
  if (held) return null;
  const read = await readSafeTravTrack(
    userId,
    { fromMs: leave.fromMs, untilMs: leave.fromMs + PREVIEW_MAX_DAYS * DAY_MS },
    DAY_POINT_CAP
  );
  const back = homeReturnAfter(
    fixesOf(withoutBadVertices(read).segments),
    home.at,
    home.radiusKm,
    leave.fromMs
  );
  // A read cut short by its cap may have missed the return: not "still away", but unknown.
  if (back === null && read.next !== null) throw new SuggestError("truncated");
  return back === null
    ? { fromMs: leave.fromMs, untilMs: window.untilMs, openEnded: true }
    : { fromMs: leave.fromMs, untilMs: back, openEnded: false };
}

/** The day's outings and the pre-filled span; `aroundMs` is the stop or leg tapped. */
export async function suggestForDay(
  userId: string,
  day: string,
  aroundMs: number | null
): Promise<TourSuggestion> {
  const { zone } = await profileZoneOf(userId);
  const window = {
    fromMs: midnightOf(day, zone).getTime(),
    untilMs: midnightOf(dayAfter(day), zone).getTime(),
  };
  const { raw, read, stops } = await deriveDay(userId, window);
  if (raw.next !== null) throw new SuggestError("truncated");
  const fixes = fixesOf(read.segments);
  if (fixes.length === 0) throw new SuggestError("noPoints");
  const home = await homeOn(userId, day, zone, window.fromMs);
  const outings = home ? findOutings(fixes, home.at, home.radiusKm) : [];
  const left = home && (await leaveAcrossNight(userId, fixes, home, window, aroundMs, outings));
  const span: (PrefillSpan & { openEnded?: boolean }) | null = left
    ? { ...left, source: "home" }
    : prefillSpan(fixes, stops, home && { at: home.at, radiusKm: home.radiusKm }, aroundMs);
  return {
    zone,
    span: span && { fromMs: span.fromMs, untilMs: span.untilMs },
    source: span?.source ?? null,
    outings,
    home: home !== null,
    privacyCut: home?.cut ?? false,
    vehicleHint: span?.source === "home" ? "motorcycle" : null,
    // An open end is the end of the day, which alone reads as a tour: the ride left home and is still away.
    kind: span ? (span.openEnded ? "roadtrip" : kindOfSpan(span, zone)) : null,
    openEnded: span?.openEnded ?? false,
  };
}

/** "bis nach Hause": from a set start to the first return home after it, up to three days on. */
export async function suggestToHome(userId: string, fromMs: number): Promise<TourSuggestion> {
  const { zone } = await profileZoneOf(userId);
  const day = localDay(new Date(fromMs), zone);
  const home = await homeOn(userId, day, zone, fromMs);
  if (!home) throw new SuggestError("noHome");
  const read = await readSafeTravTrack(
    userId,
    { fromMs, untilMs: fromMs + TO_HOME_MAX_MS },
    DAY_POINT_CAP
  );
  const fixes = fixesOf(withoutBadVertices(read).segments);
  if (fixes.length === 0) throw new SuggestError("noPoints");
  const back = homeReturnAfter(fixes, home.at, home.radiusKm, fromMs);
  if (back === null) {
    throw new SuggestError(read.next !== null ? "truncated" : "noReturnHome");
  }
  const span = { fromMs, untilMs: back };
  // Only a start at home reads as a ride from home; a start at a hotel is a trip's last day.
  const start = fixes.filter((f) => f.t >= fromMs).sort((a, b) => a.t - b.t)[0];
  const fromHome = !!start && haversineKm(home.at, start) <= home.radiusKm;
  return {
    zone,
    span,
    source: "home",
    outings: [],
    home: true,
    privacyCut: home.cut,
    vehicleHint: fromHome ? "motorcycle" : null,
    kind: kindOfSpan(span, zone),
    openEnded: false,
  };
}
