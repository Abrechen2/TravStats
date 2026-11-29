import { prisma } from "../../../db";
import { Prisma } from "../../../prisma";
import { AppError } from "../../../middleware/errorHandler";
import { PLACE_RADIUS_DEFAULT_M, fixedPlaceWindowSchema } from "../../../schemas/travtrackPlaces";
import { dayAnchorNow } from "../../../shared/time/clock";
import { localDay } from "../../../shared/time/instant";
import { fromDbDate, toDbDate } from "../../../shared/time/localDate";
import { invalidateTimeAtPlaces } from "../../timeAtPlaces/invalidate";
import { profileZoneOf } from "../../../shared/time/profileZone";
import { zoneOf } from "../../../shared/time/zoneOf";
import { stayNamesExactDays } from "../../../shared/lodgingTiming";
import { deriveHomePlaceAt } from "../../home/homePlace";
import { ENTRY_WINDOW_ADAPTERS } from "../../locationEvidence/journeys/entryWindows";
import type { FoldContext, FoldLodging, FoldPlace } from "../legs/fold";
import type { Span } from "../readSafe";
import type { FixedPlaceWindow } from "./window";

/**
 * Fixed places (spec 2026-11-05-travtrack-fixed-places, S2). `home` is never a
 * row: its point is the home the server already knows, read for the day
 * shown, and only its radius and window live in `travtrack_place_settings`.
 */

export const HOME_ID = "home";

export type FixedPlaceKind = "home" | "work" | "custom";

export type FixedPlaceCategory = "home" | "office" | "customer" | "other";

export type FixedPlace = {
  id: string;
  name: string;
  kind: FixedPlaceKind;
  lat: number | null;
  lon: number | null;
  radiusM: number;
  window: FixedPlaceWindow | null;
  /** Time at places (spec 2026-11-29): what the place is, and how it was entered. */
  category: FixedPlaceCategory;
  categoryLabel: string | null;
  address: string | null;
  externalRef: string | null;
  zone: string | null;
  validFrom: string | null;
  validUntil: string | null;
};

export type LodgingSetting = { enabled: boolean; radiusM: number };

export type PlaceBody = {
  name: string;
  kind: "work" | "custom";
  lat: number;
  lon: number;
  radiusM: number;
  window: FixedPlaceWindow | null;
  category?: "office" | "customer" | "other";
  categoryLabel?: string | null;
  address?: string | null;
  externalRef?: string | null;
  validFrom?: string | null;
  validUntil?: string | null;
};

const notFound = () => new AppError("Fixed place not found", 404, "TRAVTRACK_PLACE_NOT_FOUND");

/** A stored window, or null when what is stored is not one (read leniently, never trusted). */
function windowOf(raw: unknown): FixedPlaceWindow | null {
  const parsed = fixedPlaceWindowSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

const asJson = (w: FixedPlaceWindow | null) =>
  w === null ? Prisma.JsonNull : (w as unknown as Prisma.InputJsonValue);

async function settingsOf(userId: string) {
  const row = await prisma.travTrackPlaceSettings.findUnique({ where: { userId } });
  return {
    homeRadiusM: row?.homeRadiusM ?? PLACE_RADIUS_DEFAULT_M,
    homeWindow: windowOf(row?.homeWindow),
    lodging: {
      enabled: row?.lodgingEnabled ?? false,
      radiusM: row?.lodgingRadiusM ?? PLACE_RADIUS_DEFAULT_M,
    } satisfies LodgingSetting,
  };
}

/** The home entry on `day`: the home valid then, with the stored radius and window. */
async function homeEntry(
  userId: string,
  day: string,
  settings: Awaited<ReturnType<typeof settingsOf>>
): Promise<FixedPlace> {
  const row = await prisma.userSettings.findUnique({
    where: { userId },
    select: { data: true, homePlace: true },
  });
  const home = await deriveHomePlaceAt(row, day);
  return {
    id: HOME_ID,
    name: home?.name ?? "",
    kind: "home",
    lat: home?.lat ?? null,
    lon: home?.lon ?? null,
    radiusM: settings.homeRadiusM,
    window: settings.homeWindow,
    category: "home",
    categoryLabel: null,
    address: home?.name ?? null,
    externalRef: null,
    zone: home ? zoneOf({ lat: home.lat, lon: home.lon }) : null,
    validFrom: null,
    validUntil: null,
  };
}

type FixedPlaceRow = {
  id: string;
  name: string;
  kind: string;
  lat: number;
  lon: number;
  radiusM: number;
  window: unknown;
  category?: string | null;
  categoryLabel?: string | null;
  address?: string | null;
  externalRef?: string | null;
  zone?: string | null;
  validFrom?: Date | null;
  validUntil?: Date | null;
};

/** A row older than the category reads it from `kind`: work = office, custom = other. */
function categoryOf(r: FixedPlaceRow): "office" | "customer" | "other" {
  if (r.category === "office" || r.category === "customer" || r.category === "other")
    return r.category;
  return r.kind === "work" ? "office" : "other";
}

export const toFixedPlace = (r: FixedPlaceRow): FixedPlace => ({
  id: r.id,
  name: r.name,
  kind: r.kind === "work" ? "work" : "custom",
  lat: r.lat,
  lon: r.lon,
  radiusM: r.radiusM,
  window: windowOf(r.window),
  category: categoryOf(r),
  categoryLabel: r.categoryLabel ?? null,
  address: r.address ?? null,
  externalRef: r.externalRef ?? null,
  zone: r.zone ?? zoneOf({ lat: r.lat, lon: r.lon }),
  validFrom: r.validFrom ? fromDbDate(r.validFrom) : null,
  validUntil: r.validUntil ? fromDbDate(r.validUntil) : null,
});

/** The stored columns of a body: the category defaults from `kind`, the zone from the coordinates. */
function rowData(body: PlaceBody) {
  return {
    name: body.name,
    kind: body.kind,
    lat: body.lat,
    lon: body.lon,
    radiusM: body.radiusM,
    window: asJson(body.window),
    category: body.category ?? (body.kind === "work" ? "office" : "other"),
    categoryLabel: body.category === "other" ? (body.categoryLabel ?? null) : null,
    address: body.address ?? null,
    externalRef: body.externalRef ?? null,
    zone: zoneOf({ lat: body.lat, lon: body.lon }),
    validFrom: body.validFrom ? toDbDate(body.validFrom) : null,
    validUntil: body.validUntil ? toDbDate(body.validUntil) : null,
  };
}

/**
 * An update from a client that does not know the time-at-places fields leaves
 * them out: they keep their stored values instead of being cleared. The
 * address goes only when the coordinates moved (it would name another spot),
 * the category only when the old `kind` now contradicts it.
 */
export function withStoredFields(body: PlaceBody, stored: FixedPlaceRow): PlaceBody {
  const storedCategory = categoryOf(stored);
  const sameSpot = stored.lat === body.lat && stored.lon === body.lon;
  const category =
    body.category ??
    ((storedCategory === "office") === (body.kind === "work") ? storedCategory : undefined);
  return {
    ...body,
    category,
    categoryLabel:
      body.categoryLabel !== undefined
        ? body.categoryLabel
        : category === "other"
          ? (stored.categoryLabel ?? null)
          : null,
    address: body.address !== undefined ? body.address : sameSpot ? (stored.address ?? null) : null,
    externalRef:
      body.externalRef !== undefined
        ? body.externalRef
        : sameSpot
          ? (stored.externalRef ?? null)
          : null,
    validFrom:
      body.validFrom !== undefined
        ? body.validFrom
        : stored.validFrom
          ? fromDbDate(stored.validFrom)
          : null,
    validUntil:
      body.validUntil !== undefined
        ? body.validUntil
        : stored.validUntil
          ? fromDbDate(stored.validUntil)
          : null,
  };
}

async function today(userId: string): Promise<string> {
  const { zone } = await profileZoneOf(userId);
  return localDay(dayAnchorNow(zone), zone);
}

/** Current and upcoming bookings (day precision) whose house has no coordinates: they cannot fold. */
async function lodgingSkipped(userId: string, day: string): Promise<number> {
  return prisma.lodgingStay.count({
    where: {
      userId,
      status: { not: "cancelled" },
      datePrecision: "DAY",
      checkOutDate: { gte: toDbDate(day) },
      lodging: { OR: [{ lat: null }, { lon: null }] },
    },
  });
}

export async function listPlaces(userId: string) {
  const day = await today(userId);
  const [settings, rows, skipped] = await Promise.all([
    settingsOf(userId),
    prisma.travTrackFixedPlace.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    lodgingSkipped(userId, day),
  ]);
  return {
    places: [await homeEntry(userId, day, settings), ...rows.map(toFixedPlace)],
    lodgingAsPlace: settings.lodging,
    lodgingSkipped: skipped,
  };
}

export async function createPlace(userId: string, body: PlaceBody): Promise<FixedPlace> {
  const row = await prisma.travTrackFixedPlace.create({ data: { userId, ...rowData(body) } });
  await invalidateTimeAtPlaces(userId);
  return toFixedPlace(row);
}

export async function updatePlace(
  userId: string,
  id: string,
  body: PlaceBody
): Promise<FixedPlace> {
  const found = await prisma.travTrackFixedPlace.findFirst({ where: { id, userId } });
  if (!found) throw notFound();
  const row = await prisma.travTrackFixedPlace.update({
    where: { id },
    data: rowData(withStoredFields(body, found)),
  });
  await invalidateTimeAtPlaces(userId);
  return toFixedPlace(row);
}

export async function deletePlace(userId: string, id: string): Promise<void> {
  const { count } = await prisma.travTrackFixedPlace.deleteMany({ where: { id, userId } });
  if (count === 0) throw notFound();
  await invalidateTimeAtPlaces(userId);
}

export async function updateHome(
  userId: string,
  body: { radiusM: number; window: FixedPlaceWindow | null }
): Promise<FixedPlace> {
  const data = { homeRadiusM: body.radiusM, homeWindow: asJson(body.window) };
  await prisma.travTrackPlaceSettings.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
  await invalidateTimeAtPlaces(userId);
  return homeEntry(userId, await today(userId), await settingsOf(userId));
}

export async function setLodgingSetting(
  userId: string,
  body: LodgingSetting
): Promise<LodgingSetting> {
  const data = { lodgingEnabled: body.enabled, lodgingRadiusM: body.radiusM };
  await prisma.travTrackPlaceSettings.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
  await invalidateTimeAtPlaces(userId);
  return body;
}

/** A place's zone for its window; resolved only when it has one (a window is read in the place's zone). */
const zoneForWindow = (p: { lat: number; lon: number }, window: FixedPlaceWindow | null) =>
  window === null ? null : zoneOf({ lat: p.lat, lon: p.lon });

export async function lodgingsIn(
  userId: string,
  window: Span,
  radiusM: number
): Promise<FoldLodging[]> {
  const adapter = ENTRY_WINDOW_ADAPTERS.lodging;
  if ("none" in adapter) return [];
  const entries = await adapter.read(userId, window);
  if (entries.length === 0) return [];
  const stays = await prisma.lodgingStay.findMany({
    where: { userId, id: { in: entries.map((e) => e.id) } },
    select: {
      id: true,
      checkIn: true,
      checkOut: true,
      datePrecision: true,
      nights: true,
      lodging: { select: { name: true, lat: true, lon: true } },
    },
  });
  const byId = new Map(stays.map((s) => [s.id, s]));
  return entries.flatMap((e): FoldLodging[] => {
    const s = byId.get(e.id);
    // Day precision only: a month- or year-precision stay holds placeholder dates, not a span.
    if (!s || !stayNamesExactDays(s)) return [];
    if (s.lodging.lat === null || s.lodging.lon === null) return [];
    return [
      {
        stayId: s.id,
        name: s.lodging.name,
        lat: s.lodging.lat,
        lon: s.lodging.lon,
        radiusM,
        fromMs: e.fromMs,
        untilMs: e.untilMs,
      },
    ];
  });
}

/** What a day folds into: its fixed places (home as valid that day) and, if enabled, its bookings. */
export async function foldContextFor(
  userId: string,
  window: Span,
  day: string
): Promise<FoldContext> {
  const [settings, rows] = await Promise.all([
    settingsOf(userId),
    prisma.travTrackFixedPlace.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
  ]);
  const home = await homeEntry(userId, day, settings);
  const places: FoldPlace[] = [];
  if (home.lat !== null && home.lon !== null) {
    places.push({
      id: HOME_ID,
      name: home.name,
      kind: "home",
      lat: home.lat,
      lon: home.lon,
      radiusM: home.radiusM,
      window: home.window,
      zone: zoneForWindow({ lat: home.lat, lon: home.lon }, home.window),
    });
  }
  for (const r of rows.map(toFixedPlace)) {
    places.push({
      id: r.id,
      name: r.name,
      kind: r.kind,
      lat: r.lat!,
      lon: r.lon!,
      radiusM: r.radiusM,
      window: r.window,
      zone: zoneForWindow({ lat: r.lat!, lon: r.lon! }, r.window),
    });
  }
  const lodgings = settings.lodging.enabled
    ? await lodgingsIn(userId, window, settings.lodging.radiusM)
    : [];
  return { places, lodgings };
}
