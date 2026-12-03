import { createHash } from "crypto";

import { prisma } from "../../../db";
import { Prisma } from "../../../prisma";
import { parseTrackFile } from "./parseTrackFile";
import { ingestTrack } from "./ingestTrack";
import { filterParsedTrack } from "../../tracks/recordingJitter";
import { ingestedTrackColumns } from "./trackRow";
import { readArchiveBlock, restoredTrackColumns, type ArchiveBlock } from "./gpxArchive";
import { prefillTourDateFromTrack } from "../tourDay";
import { dayColumn } from "../../tripSuggestions/time";
import { tourJitterMode } from "../../tracks/jitterProfiles";
import { ROADTRIP_VEHICLES } from "../../../shared/tour/roadtrip";
import {
  detectSourceApp,
  findNearDuplicate,
  geometryHash,
  minuteOfTime,
  suggestedDay,
  untimedInstant,
} from "./untimedTrack";
import { ensureTourDomainEnabled } from "../../domainVisibility";
import { propagateWrite, shareSnapshot } from "../../sharing/propagate";

/**
 * Recordings from files — one GPX/TCX/FIT, or many out of a ZIP — each placed
 * on the tour it belongs to (owner, 2026-09-25: tours move between accounts
 * with their recordings).
 *
 * Our own export carries a TravStats block (see `gpxArchive.ts`): the tour it
 * came from and every figure measured on the raw points. Such a file finds
 * its tour by id in this account, else by name among this account's tours of
 * the same kind (a moved account), else it creates the day tour — so the ZIP
 * alone moves tours with their recordings. A ROADTRIP is not created from a
 * recording: its stations are its substance and come from the spreadsheet,
 * which is therefore read first.
 *
 * Any other file becomes a new day tour of its own, named after the
 * recording. It is never attached to an existing tour by name — "Morning
 * run" names a hundred walks.
 *
 * The same file twice is one recording: our files by the recording's own
 * reference, other files by a hash of their bytes.
 *
 * A dry run writes nothing and reports what WOULD happen, as the spreadsheet
 * import does.
 */

export interface ArchiveFile {
  name: string;
  content: Buffer;
}

export type ArchiveAction = "attach" | "createTour" | "duplicate" | "error";

export interface ArchiveFileOutcome {
  file: string;
  action: ArchiveAction;
  tourId: string | null;
  tourName: string | null;
  /** Fixed vocabulary for `error` — the client picks the sentence. */
  message?: "unreadable" | "noTimestamps" | "dateRequired" | "roadtripNotFound" | "ambiguousTour";
  /**
   * Set for a GPX with no timestamps: the dialog asks for its day. `date` is
   * the day that is (or, in a dry run, would be) used, `dateSource` where it
   * came from — "user" (typed at import) or "file" (the GPX's own metadata).
   */
  untimed?: {
    date: string | null;
    startTime: string | null;
    dateSource: "user" | "file" | null;
  };
  /** The app the GPX `creator` names, and the vehicle it suggests (the user decides). */
  sourceApp?: string | null;
  suggestedVehicle?: string | null;
  vehicle?: string | null;
  /** The same ride is already stored (by geometry or by start, end and length), in this tour. */
  duplicateOf?: string | null;
}

/** What the user said about one file at import (keyed by the file's name). */
export interface ImportFileChoice {
  date?: string | null;
  startTime?: string | null;
  vehicle?: string | null;
}

export interface ImportOptions {
  /** The vehicle for every file that has none of its own. */
  vehicle?: string | null;
  files?: Record<string, ImportFileChoice>;
}

const ROAD_VEHICLES = new Set(["car", "motorcycle", "motorhome", "campervan", "caravan"]);

/** The leg mode a tour made for this vehicle starts with; no vehicle keeps the on-foot default. */
function modeForVehicle(vehicle: string | null): string {
  if (vehicle === null) return "foot";
  if (ROAD_VEHICLES.has(vehicle)) return "road";
  return vehicle === "bicycle" ? "bike" : "foot";
}

const isVehicle = (v: string | null | undefined): v is string =>
  typeof v === "string" && (ROADTRIP_VEHICLES as readonly string[]).includes(v);

interface RouteRef {
  id: string;
  name: string;
}

const PENDING = "pending:";
const day = (d: Date): string => d.toISOString().slice(0, 10);

function baseName(file: string): string {
  const leaf = file.split(/[\\/]/).pop() ?? file;
  return leaf.replace(/\.(gpx|tcx|fit)$/i, "").trim() || "Tour";
}

/** The caller's tours of one kind with this name, and the days they touch. */
async function toursNamed(userId: string, kind: string, name: string) {
  const rows = await prisma.tripRoute.findMany({
    where: { userId, kind, name: { equals: name.trim(), mode: "insensitive" } },
    select: {
      id: true,
      name: true,
      tracks: { select: { startedAt: true } },
      stops: { select: { startDate: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    days: new Set([
      ...r.tracks.map((t) => day(t.startedAt)),
      ...r.stops.flatMap((s) => (s.startDate ? [day(s.startDate)] : [])),
    ]),
  }));
}

export async function importTrackArchive(
  userId: string,
  files: readonly ArchiveFile[],
  dryRun: boolean,
  options: ImportOptions = {}
): Promise<ArchiveFileOutcome[]> {
  const out: ArchiveFileOutcome[] = [];
  /** Source tour id → route in this account, so two recordings of one tour land together. */
  const placed = new Map<string, RouteRef>();
  /** Hashes and references already taken by an earlier file of this run. */
  const takenInRun = new Set<string>();

  for (const file of files) {
    const parsedFile = await parseTrackFile(file.content, file.name);
    if (!parsedFile) {
      out.push({
        file: file.name,
        action: "error",
        tourId: null,
        tourName: null,
        message: "unreadable",
      });
      continue;
    }

    const block: ArchiveBlock | null =
      parsedFile.format === "gpx" ? readArchiveBlock(file.content.toString("utf8")) : null;

    let columns: Record<string, unknown>;
    let externalRef: string;
    /** What a foreign file adds to the tour it creates (nothing for our own files). */
    let extra: Partial<ArchiveFileOutcome> = {};
    let createdVehicle: string | null = null;
    let createdTags: string[] = [];
    let createdDay: { date: string; startTime: string | null } | null = null;
    if (block) {
      columns = restoredTrackColumns(parsedFile.track, block);
      externalRef = block.track.externalRef ?? `travstats:${block.track.id}`;
    } else {
      const choice = options.files?.[file.name] ?? {};
      const vehicleChoice = choice.vehicle ?? options.vehicle ?? null;
      createdVehicle = isVehicle(vehicleChoice) ? vehicleChoice : null;
      const app = parsedFile.format === "gpx" ? detectSourceApp(parsedFile.track.creator) : null;
      if (app) createdTags = [app.name];
      const timed = parsedFile.track.startedAt !== null && parsedFile.track.endedAt !== null;
      const info: Partial<ArchiveFileOutcome> = {
        sourceApp: app?.name ?? null,
        suggestedVehicle: app?.motorcycle ? "motorcycle" : null,
        vehicle: createdVehicle,
      };

      // A GPX with no timestamps takes the day the user gives (else the file's
      // own metadata day); any other format without times stays refused.
      let untimedAt: Date | undefined;
      if (!timed && parsedFile.format === "gpx") {
        const typed = choice.date ?? null;
        const date = typed ?? suggestedDay(parsedFile.track);
        const startTime = choice.startTime ?? null;
        info.untimed = {
          date,
          startTime,
          dateSource: typed ? "user" : date ? "file" : null,
        };
        if (!date) {
          out.push({
            file: file.name,
            action: "error",
            tourId: null,
            tourName: null,
            ...info,
            message: "dateRequired",
          });
          continue;
        }
        untimedAt = untimedInstant(parsedFile.track, date, startTime);
        createdDay = { date, startTime };
      }

      // A foreign file lands in a new tour (below), filtered as that tour's
      // mode would be (forgejo#319).
      const jitterMode = tourJitterMode({ mode: modeForVehicle(createdVehicle) });
      const ingested = ingestTrack(filterParsedTrack(parsedFile.track, jitterMode), { untimedAt });
      if (!ingested) {
        out.push({
          file: file.name,
          action: "error",
          tourId: null,
          tourName: null,
          ...info,
          message: "noTimestamps",
        });
        continue;
      }
      columns = {
        ...ingestedTrackColumns(ingested),
        source: parsedFile.format,
        name: parsedFile.track.name,
        truncated: false,
      };
      externalRef = ingested.timesKnown
        ? `sha256:${createHash("sha256").update(file.content).digest("hex")}`
        : geometryHash(parsedFile.track.points);
      extra = { ...extra, ...info };

      if (!ingested.timesKnown) {
        const near = await findNearDuplicate(userId, parsedFile.track.points, ingested.distanceKm);
        if (near) {
          out.push({
            ...extra,
            file: file.name,
            action: "duplicate",
            tourId: near.routeId,
            tourName: near.routeName,
            duplicateOf: near.routeId,
          });
          continue;
        }
      }
    }

    // ---- which tour
    let route: RouteRef | null = null;
    let create: { name: string; kind: string; activity: string | null; mode: string } | null = null;

    if (block) {
      const t = block.tour;
      const own = await prisma.tripRoute.findFirst({
        where: { id: t.id, userId, kind: t.kind },
        select: { id: true, name: true },
      });
      route = own ?? placed.get(t.id) ?? null;
      if (!route) {
        const named = await toursNamed(userId, t.kind, t.name);
        const onDay = named.filter((n) => n.days.has(day(new Date(block.track.startedAt))));
        const pick = named.length === 1 ? named : onDay;
        if (pick.length === 1) route = { id: pick[0].id, name: pick[0].name };
        else if (pick.length > 1) {
          out.push({
            file: file.name,
            action: "error",
            tourId: null,
            tourName: t.name,
            message: "ambiguousTour",
          });
          continue;
        } else if (t.kind === "roadtrip") {
          out.push({
            file: file.name,
            action: "error",
            tourId: null,
            tourName: t.name,
            message: "roadtripNotFound",
          });
          continue;
        } else {
          create = { name: t.name, kind: "tour", activity: t.activity, mode: t.mode };
        }
      }
    } else {
      const taken = await prisma.tripRouteTrack.findFirst({
        where: { externalRef, route: { userId } },
        select: { route: { select: { id: true, name: true } } },
      });
      if (taken || takenInRun.has(externalRef)) {
        out.push({
          ...extra,
          file: file.name,
          action: "duplicate",
          tourId: taken?.route.id ?? null,
          tourName: taken?.route.name ?? null,
        });
        continue;
      }
      create = {
        name: parsedFile.track.name?.trim() || baseName(file.name),
        kind: "tour",
        activity: null,
        mode: modeForVehicle(createdVehicle),
      };
    }

    // ---- the same recording already there?
    if (route && !route.id.startsWith(PENDING)) {
      // Back in its own account, our file names the very recording it was
      // written from — which usually carries no reference of its own.
      const existing = await prisma.tripRouteTrack.findFirst({
        where: {
          routeId: route.id,
          OR: [{ externalRef }, ...(block ? [{ id: block.track.id }] : [])],
        },
        select: { id: true },
      });
      if (existing || takenInRun.has(`${route.id}|${externalRef}`)) {
        out.push({
          ...extra,
          file: file.name,
          action: "duplicate",
          tourId: route.id,
          tourName: route.name,
        });
        continue;
      }
    }

    // ---- write
    let createdTour = false;
    if (!route && create) {
      createdTour = true;
      if (!dryRun) await ensureTourDomainEnabled(userId);
      route = dryRun
        ? { id: `${PENDING}${file.name}`, name: create.name }
        : // share-exempt: a new tour stands alone (no trip, no group); its tracks propagate below
          await prisma.tripRoute.create({
            data: {
              userId,
              name: create.name.slice(0, 200),
              kind: "tour",
              mode: create.mode,
              activity: create.activity,
              vehicle: createdVehicle,
              tags: createdTags,
              // A recording with no times of its own takes the day the user gave.
              ...(createdDay
                ? {
                    tourDate: dayColumn(createdDay.date),
                    tourStartMinute: createdDay.startTime
                      ? minuteOfTime(createdDay.startTime)
                      : null,
                  }
                : {}),
            },
            select: { id: true, name: true },
          });
      if (block) placed.set(block.tour.id, route);
    }
    if (!route) continue;

    if (!dryRun) {
      const routeBefore = await shareSnapshot(prisma, "tour", route.id);
      await prisma.tripRouteTrack.create({
        data: {
          ...(columns as Omit<
            Prisma.TripRouteTrackUncheckedCreateInput,
            "routeId" | "externalRef"
          >),
          routeId: route.id,
          externalRef,
        },
      });
      // A day tour with no date takes the recording's day (D2).
      await prefillTourDateFromTrack(route.id, columns as { startedAt: Date; geometry: unknown });
      await propagateWrite(prisma, userId, "tour", route.id, routeBefore);
    }
    takenInRun.add(externalRef);
    takenInRun.add(`${route.id}|${externalRef}`);
    out.push({
      ...extra,
      file: file.name,
      action: createdTour ? "createTour" : "attach",
      tourId: route.id.startsWith(PENDING) ? null : route.id,
      tourName: route.name,
    });
  }

  return out;
}
