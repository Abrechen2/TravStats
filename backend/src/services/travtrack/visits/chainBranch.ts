/**
 * Chain branches from POI data (prod 2026-11-26, McDonald's Völs).
 *
 * The owner stood 40 minutes at a McDonald's that was not among his places, with a smart list
 * following the chain (auto-accept on), and nothing happened. Two things met: the plain stay scan
 * had already written a nameless "stay.dwell" finding for the stop, so the visit projection read
 * the stop as `known` and never looked for a venue; and the venue lookup itself (Overpass) timed
 * out or answered 502 that week, which only ever defers a stop. A brand rule matched only a place
 * the account already had.
 *
 * This step asks the configured geocoder's nearby POIs (the same throttled, cached
 * `stayIdentityView` the stop resolution uses — no new provider) for a stop of at least
 * `CHAIN_MIN_MINUTES`, and matches the ones within `CHAIN_RADIUS_M` against the account's
 * brand-rule names: by `brand:wikidata` where the venue layer answered, else by the POI's name
 * ("McDonald's Völs" starts with "McDonald's"). A match becomes the finding "<Brand> <Ort>" with
 * the category the list's places already carry; a rule with auto-accept and the POI within its
 * auto-accept distance takes it through the owner's accept path marked `brandRule` (undoable, the
 * list entry provenance "automatisch (Kettenregel)"); otherwise it is a suggestion in the inbox and
 * on the list. An entry already holding the stop (a visit, a lodging stay — `judgeCover`) wins.
 */
import { prisma } from "../../../db";
import { localDay } from "../../../shared/time/instant";
import { haversineKm } from "../../../shared/geo/haversine";
import logger from "../../../utils/logger";
import { stayIdentityView } from "../../dawarich/stays/identity";
import type { StayCandidate, StayIdentityView } from "../../dawarich/stays/identityCombine";
import { acceptStay } from "../../dawarich/stays/review";
import { tripForStay } from "../../dawarich/stays/tripMatch";
import { explanation } from "../../locationEvidence/envelope";
import { STAY_ALGORITHM } from "../../locationEvidence/types";
import { BRAND_RULE } from "../../places/brandRules";
import { judgeCover, loadCoverContext } from "../../suggestions/covered";
import type { Stop } from "../legs";
import { STOP_SHAPE } from "../stopPlaces/identity";
import { ownerStopName } from "../stopPlaces/ownerName";
import { inPrivacyZone } from "../classify";
import type { CircleSet } from "../privacyCircles";
import type { BrandMatch, BrandRuleInput } from "./brandMatch";
import { osmCategory } from "./osmCategory";
import { stopTimes } from "./stops";
import { publish } from "./publish";
import type { ResolveDeps } from "./resolve";

/** A shorter stop is a red light or a drive-through queue, not a visit worth a place. */
export const CHAIN_MIN_MINUTES = 10;
/** How far from the stop a branch may stand: a restaurant's door, not the next block. */
export const CHAIN_RADIUS_M = 75;
/** A stop whose lookup named no branch is not asked again for this long (a restart forgets). */
const MISS_MEMORY_MS = 86_400_000;
const MISS_MEMORY_MAX = 5000;
const misses = new Map<string, number>();

export const clearChainMemory = (): void => misses.clear();

export type ChainHit = {
  name: string;
  lat: number;
  lon: number;
  osmRef: string | null;
  category: string;
  distanceM: number;
  matches: BrandMatch[];
  auto: boolean;
};

export type ChainLookup = { kind: "hit"; hit: ChainHit } | { kind: "none" } | { kind: "failed" };

const norm = (v: string): string =>
  v
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/['’‘`´]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** "McDonald's Völs" names the chain "McDonald's"; "McCafé" and "Old McDonald Farm" do not. */
export function namesBrand(poiName: string | null | undefined, brandName: string): boolean {
  if (!poiName) return false;
  const poi = norm(poiName);
  const brand = norm(brandName);
  return brand.length > 0 && (poi === brand || poi.startsWith(`${brand} `));
}

function strengthOf(c: StayCandidate, rule: BrandRuleInput): "id" | "name" | null {
  if (c.brand?.disused) return null;
  if (c.brand?.wikidata) return c.brand.wikidata === rule.brandWikidataId ? "id" : null;
  return namesBrand(c.brand?.name, rule.brandName) || namesBrand(c.name, rule.brandName)
    ? "name"
    : null;
}

const metersBetween = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) =>
  Math.round(haversineKm(a, b) * 1000);

/** The category the list's own places carry most often; the POI's own type otherwise. */
async function listCategory(listId: string, fallback: string): Promise<string> {
  const rows = await prisma.placeListEntry.findMany({
    where: { listId },
    select: { place: { select: { category: true } } },
    take: 200,
  });
  const counts = new Map<string, number>();
  for (const r of rows) {
    const c = r.place.category;
    if (c && c !== "other") counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return top?.[0] ?? fallback;
}

/** The nearest POI within reach that one of the rules names, read from one lookup. */
export function pickBranch(
  view: StayIdentityView,
  stop: { lat: number; lon: number; fromMs: number; untilMs: number },
  rules: readonly BrandRuleInput[]
): { candidate: StayCandidate; matches: BrandMatch[]; distanceM: number } | null {
  const minutes = (stop.untilMs - stop.fromMs) / 60_000;
  const near = view.candidates
    .map((c) => ({ c, d: metersBetween(stop, c) }))
    .filter((x) => x.d <= CHAIN_RADIUS_M)
    .sort((a, b) => a.d - b.d);
  for (const { c, d } of near) {
    const matches: BrandMatch[] = [];
    for (const rule of rules) {
      if (minutes < rule.minDwellMinutes || minutes > rule.maxDwellMinutes) continue;
      if (d > rule.maxDistanceM) continue;
      const strength = strengthOf(c, rule);
      if (!strength) continue;
      matches.push({
        ruleId: rule.id,
        listId: rule.listId,
        listName: rule.listName,
        brandWikidataId: rule.brandWikidataId,
        brandName: rule.brandName,
        strength,
        // Owner decision 2026-11-29: a name-only match (a POI named "<Brand> …" within reach of a
        // stop of at least ten minutes) is taken without asking like an id match — the Völs case,
        // where the venue layer was down — marked "automatisch (Kettenregel)" and undoable. This
        // deliberately differs from the venue pick path (`brandMatch.ts`), where a name match
        // never auto-accepts.
        auto: rule.autoAccept && d <= rule.autoAcceptDistanceM,
      });
    }
    if (matches.length > 0) return { candidate: c, matches, distanceM: d };
  }
  return null;
}

export async function findChainBranch(
  userId: string,
  stop: { lat: number; lon: number; fromMs: number; untilMs: number },
  rules: readonly BrandRuleInput[],
  options: { immich: boolean; deps?: ResolveDeps }
): Promise<ChainLookup> {
  const view = await (options.deps?.identity ?? stayIdentityView)(
    userId,
    {
      id: `stop:${stop.fromMs}-${stop.untilMs}`,
      lat: stop.lat,
      lon: stop.lon,
      sourceStartAt: new Date(stop.fromMs),
      sourceEndAt: new Date(stop.untilMs),
    },
    options.immich,
    STOP_SHAPE
  );
  // The geocoder did not answer: an outage is never remembered as "no branch here".
  if (view.candidatesState === "degraded") return { kind: "failed" };
  const found = pickBranch(view, stop, rules);
  if (!found) return { kind: "none" };
  const { candidate, matches, distanceM } = found;
  const first = matches[0];
  const ort = candidate.city ?? view.address?.city ?? null;
  const name =
    ort && !norm(first.brandName).includes(norm(ort))
      ? `${first.brandName} ${ort}`
      : first.brandName;
  return {
    kind: "hit",
    hit: {
      name,
      lat: candidate.lat,
      lon: candidate.lon,
      osmRef: candidate.osmRef ?? null,
      category: await listCategory(first.listId, osmCategory(candidate.type)),
      distanceM,
      matches,
      auto: matches.some((m) => m.auto),
    },
  };
}

/** What the visit projection hands the step; its own run context satisfies it (and is updated). */
export interface ChainRunContext {
  userId: string;
  rev: number;
  immich: boolean;
  profileZone: string;
  brandRules: BrandRuleInput[];
  trips: Parameters<typeof tripForStay>[0];
  circles: CircleSet;
  deps: { resolve?: ResolveDeps };
  /** The run's budgets: a chain lookup and a chain finding count like the projection's own. */
  lookupsLeft: number;
  findingsLeft: number;
  /** Stops left waiting on a lookup that failed in this run (the day's backoff). */
  waiting: number;
  result: {
    created: number;
    autoAccepted: number;
    autoFailed: number;
    deferred: number;
    interrupted: boolean;
  };
}

export type ChainOutcome =
  "accepted" | "suggested" | "covered" | "none" | "failed" | "deferred" | "stale";

/**
 * The step as the projection's stop handler reads it: a verdict for the stop, or null to carry
 * on as before. A failed lookup holds the day (its backoff) where nothing else will
 * (`holdOnFailure`); the budget running out leaves the stop for the next run.
 */
export async function chainForStop(
  ctx: ChainRunContext,
  stop: Stop,
  args: Parameters<typeof chainStep>[2] & { holdOnFailure: boolean }
): Promise<{ open: boolean; go: boolean } | null> {
  const out = await chainStep(ctx, stop, args);
  if (out === "accepted" || out === "suggested") return { open: false, go: true };
  if (out === "stale") {
    ctx.result.interrupted = true;
    return { open: true, go: false };
  }
  if (out === "deferred" && args.holdOnFailure) {
    ctx.result.deferred++;
    return { open: true, go: true };
  }
  if (out === "failed" && args.holdOnFailure) {
    ctx.waiting++;
    return { open: true, go: true };
  }
  return null;
}

/**
 * One stop. `existing` is a nameless plain stay finding already holding the stop (pending,
 * placeless, no venue): it is upgraded in place instead of a second finding being written.
 */
export async function chainStep(
  ctx: ChainRunContext,
  stop: Stop,
  args: {
    generation: bigint;
    zone: string;
    key: string;
    existingIds?: readonly string[];
  }
): Promise<ChainOutcome> {
  const { userId } = ctx;
  const minutes = (stop.untilMs - stop.fromMs) / 60_000;
  if (ctx.brandRules.length === 0 || minutes < CHAIN_MIN_MINUTES) return "none";
  let existing: { id: string; evidence: unknown } | null = null;
  if (args.existingIds) {
    const rows = await prisma.dawarichStay.findMany({
      where: { id: { in: [...args.existingIds] }, userId },
      select: { id: true, status: true, provider: true, placeId: true, name: true, evidence: true },
    });
    const plain = rows.filter((r) => {
      const e = (r.evidence ?? {}) as { visit?: unknown; ownerNamed?: unknown };
      return (
        r.status === "pending" &&
        r.provider === "travtrack" &&
        !r.placeId &&
        !r.name &&
        !e.visit &&
        !e.ownerNamed
      );
    });
    // Anything else already answers the stop: a named finding, a decision the owner made.
    if (plain.length !== 1 || rows.length !== 1) return "none";
    existing = plain[0];
  }
  const memory = `${userId}:${existing?.id ?? args.key}`;
  const missedAt = misses.get(memory);
  if (missedAt !== undefined && Date.now() - missedAt < MISS_MEMORY_MS) return "none";
  const span = { fromMs: stop.fromMs, untilMs: stop.untilMs };
  if (await ownerStopName(userId, span)) return "none";
  if (ctx.lookupsLeft <= 0 || ctx.findingsLeft <= 0) return "deferred";
  ctx.lookupsLeft--;
  const found = await findChainBranch(userId, { ...stop.anchor, ...span }, ctx.brandRules, {
    immich: ctx.immich,
    deps: ctx.deps.resolve,
  });
  if (found.kind !== "hit") {
    if (found.kind === "none") {
      if (misses.size >= MISS_MEMORY_MAX) {
        const oldest = misses.keys().next().value;
        if (oldest !== undefined) misses.delete(oldest);
      }
      misses.set(memory, Date.now());
    }
    return found.kind;
  }
  const { hit } = found;
  // A branch inside or beside a privacy zone is never offered, whatever the stop's own anchor.
  if (inPrivacyZone(hit, ctx.circles(stop.fromMs))) return "none";
  const startAt = new Date(stop.fromMs);
  const endAt = new Date(stop.untilMs);
  const startDay = localDay(startAt, ctx.profileZone);
  const trip = tripForStay(ctx.trips, startDay, localDay(endAt, ctx.profileZone)).trip;
  const cover = judgeCover(
    {
      startAt,
      endAt,
      lat: hit.lat,
      lon: hit.lon,
      zone: args.zone,
      tripId: trip?.id ?? null,
      evidenceKey: args.key,
      // The branch name, so the stay-name rule of `judgeCover` applies here too.
      name: hit.name,
    },
    await loadCoverContext(userId, startAt, endAt)
  );
  if (cover.covered) return "covered";
  const prior = (existing?.evidence ?? {}) as Record<string, unknown>;
  const evidence = {
    ...prior,
    zone: args.zone,
    source: "travtrack",
    // Every placeholder of the DE/EN line is filled: with `minutes` alone the card printed
    // "{{observedMinutes}} gemessen" as it stood.
    explanation:
      prior.explanation ??
      explanation("stay.stop", {
        minutes: Math.round(minutes),
        observedMinutes: Math.round(stopTimes(stop).observedMs / 60_000),
        inferredMinutes: Math.round(stopTimes(stop).inferredMs / 60_000),
        radiusM: CHAIN_RADIUS_M,
        distanceM: hit.distanceM,
      }),
    visit: { venue: { name: hit.name, osmRef: hit.osmRef, category: hit.category } },
    brandMatches: hit.matches,
    chain: { distanceM: hit.distanceM, radiusM: CHAIN_RADIUS_M },
  };
  let rowId: string | null = existing?.id ?? null;
  const written = await publish(userId, args.generation, async (tx) => {
    if (existing) {
      const n = await tx.dawarichStay.updateMany({
        where: { id: existing.id, userId, status: "pending", placeId: null },
        data: {
          evidence: evidence as object,
          name: hit.name,
          lat: hit.lat,
          lon: hit.lon,
          tripId: trip?.id ?? null,
        },
      });
      return n.count ? "created" : "duplicate";
    }
    const row = await tx.dawarichStay.createMany({
      skipDuplicates: true,
      data: [
        {
          userId,
          fingerprint: args.key,
          sourceStartAt: startAt,
          sourceEndAt: endAt,
          sourceLat: stop.anchor.lat,
          sourceLon: stop.anchor.lon,
          startAt,
          endAt,
          lat: hit.lat,
          lon: hit.lon,
          zone: args.zone,
          pointCount: 0,
          evidence: evidence as object,
          name: hit.name,
          tripId: trip?.id ?? null,
          provider: "travtrack",
          providerRev: ctx.rev,
          algorithmVersion: STAY_ALGORITHM,
          evidenceKey: args.key,
        },
      ],
    });
    if (!row.count) return "duplicate";
    rowId =
      (
        await tx.dawarichStay.findFirst({
          where: { userId, fingerprint: args.key },
          select: { id: true },
        })
      )?.id ?? null;
    return "created";
  });
  if (written === "stale" || written === "revoked") return "stale";
  if (written === "duplicate" || !rowId) return "none";
  if (!existing) {
    ctx.result.created++;
    ctx.findingsLeft--;
  }
  if (!hit.auto) return "suggested";
  try {
    await acceptStay(
      userId,
      rowId,
      {
        placeId: null,
        tripId: trip?.id ?? null,
        name: hit.name,
        lat: hit.lat,
        lon: hit.lon,
        startAt: { kind: "instant", utc: startAt, bareZ: false },
        endAt: { kind: "instant", utc: endAt, bareZ: false },
      },
      { createdBy: BRAND_RULE }
    );
    // A name match is still the rule's chain: the place remembers the brand, so the next stay
    // there is matched by its own place (`dwellBrands.ts`).
    const placeId =
      (await prisma.dawarichStay.findUnique({ where: { id: rowId }, select: { placeId: true } }))
        ?.placeId ?? null;
    if (placeId)
      await prisma.place.updateMany({
        where: { id: placeId, userId, brandWikidataId: null },
        data: { brandWikidataId: hit.matches.find((m) => m.auto)!.brandWikidataId },
      });
    ctx.result.autoAccepted++;
    return "accepted";
  } catch (error) {
    // Left pending in the inbox with its match shown: never a silent loss.
    ctx.result.autoFailed++;
    logger.warn({
      operation: "travtrack.visits.chainAcceptFailed",
      userId,
      error: (error as Error).message,
    });
    return "suggested";
  }
}
