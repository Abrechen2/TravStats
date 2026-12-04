/**
 * Calendar event locations sent to the geocoder (owner rule 2026-11-24/-25: an outbound use of
 * an account's location data names the target and asks first).
 *
 * The account's switch `calendarGeocodeLocations` is the wish; it only takes effect once the
 * account confirmed THIS geocoder (`requireUseConsent`, service `calendarGeocoder`, bound to
 * provider and host). The matching runs in the background, so only "always" can apply: a
 * confirmation is asked when the switch is turned on, and again after the admin points the
 * geocoder at another host. Until then the matching works without the geocoder and the settings
 * say why (`status: "needsConfirmation"`), never silently.
 */
import { prisma } from "../../db";
import { resolveNominatimBase } from "../geo/nominatim";
import { egressBlock, type EgressBlock } from "../externalServices/egress";
import {
  hostOf,
  locationOf,
  requireUseConsent,
  type Disclosure,
  type UseConfirmation,
} from "../externalServices/useConsent";

/** The catalogue id of the geocoder (its admin switch, under the internet switch). */
const GEOCODER_SERVICE_ID = "geocoder";

/** Only the event's location text is sent — never its title, time, notes or attendees. */
export const CALENDAR_GEOCODE_FIELDS = ["eventLocation"] as const;

export type CalendarGeocodeStatus = "off" | "blocked" | "needsConfirmation" | "active";

export interface CalendarGeocodeState {
  /** The account's switch. */
  enabled: boolean;
  status: CalendarGeocodeStatus;
  /** Why the egress refuses, when `status` is `blocked`. */
  blocked: EgressBlock | null;
  /** What would be sent and where — shown beside the switch whether it is on or off. */
  disclosure: Disclosure;
}

export async function calendarGeocodeDisclosure(): Promise<Disclosure> {
  const base = await resolveNominatimBase();
  return {
    serviceId: "calendarGeocoder",
    host: hostOf(base),
    provider: "nominatim",
    location: locationOf(base),
    fields: [...CALENDAR_GEOCODE_FIELDS],
    pointCount: 0,
    privacyZonesApplied: null,
  };
}

/** The switch, the egress and the stored confirmation for the geocoder's current target. */
export async function calendarGeocodeState(userId: string): Promise<CalendarGeocodeState> {
  const [settings, disclosure, blocked] = await Promise.all([
    prisma.userSettings.findUnique({
      where: { userId },
      select: { calendarGeocodeLocations: true },
    }),
    calendarGeocodeDisclosure(),
    egressBlock(GEOCODER_SERVICE_ID),
  ]);
  const enabled = settings?.calendarGeocodeLocations === true;
  if (!enabled) return { enabled, status: "off", blocked, disclosure };
  if (blocked) return { enabled, status: "blocked", blocked, disclosure };
  const verdict = await requireUseConsent(userId, disclosure, undefined);
  return { enabled, status: verdict.ok ? "active" : "needsConfirmation", blocked, disclosure };
}

/**
 * Turning the switch on stores the confirmation it came with ("always" only: the matching runs
 * unattended, a one-time allowance would cover nothing). Without a matching one the answer is
 * the disclosure and nothing is saved. Turning it off needs no confirmation and keeps the stored
 * one, so switching back on to the same target does not ask again.
 */
export async function setCalendarGeocode(
  userId: string,
  enabled: boolean,
  confirmation: UseConfirmation | undefined
): Promise<{ ok: true; state: CalendarGeocodeState } | { ok: false; disclosure: Disclosure }> {
  if (enabled) {
    const disclosure = await calendarGeocodeDisclosure();
    const always = confirmation?.mode === "always" ? confirmation : undefined;
    const verdict = await requireUseConsent(userId, disclosure, always);
    if (!verdict.ok) return { ok: false, disclosure: verdict.disclosure };
  }
  await prisma.userSettings.upsert({
    where: { userId },
    update: { calendarGeocodeLocations: enabled },
    create: { userId, data: {}, calendarGeocodeLocations: enabled },
  });
  return { ok: true, state: await calendarGeocodeState(userId) };
}
