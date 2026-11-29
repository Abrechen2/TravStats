import { z } from "./zod";

import { WINDOW_TIME } from "../services/travtrack/places/window";

/**
 * TravTrack's fixed places (spec 2026-11-05-travtrack-fixed-places, S2). Every
 * body is strict: a field the contract does not name is refused, so a client
 * that sends a second home point learns it at once.
 */

export const PLACE_RADIUS_MIN_M = 25;
export const PLACE_RADIUS_MAX_M = 2000;
export const PLACE_RADIUS_DEFAULT_M = 150;

const radiusM = z.number().int().min(PLACE_RADIUS_MIN_M).max(PLACE_RADIUS_MAX_M);

const clock = z.string().regex(WINDOW_TIME, "HH:MM");

export const fixedPlaceWindowSchema = z
  .object({
    days: z
      .array(z.number().int().min(1).max(7))
      .min(1)
      .max(7)
      .refine((d) => new Set(d).size === d.length, "days must be distinct"),
    from: clock,
    until: clock,
  })
  .strict()
  .refine((w) => w.from !== w.until, "`from` and `until` must differ");

/** A new address-picked place's radius (spec 2026-11-29-time-at-places); home and lodging keep 150. */
export const FIXED_PLACE_RADIUS_DEFAULT_M = 75;

export const FIXED_PLACE_CATEGORIES = ["office", "customer", "other"] as const;
export type FixedPlaceCategoryInput = (typeof FIXED_PLACE_CATEGORIES)[number];

const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");

const placeFields = {
  name: z.string().trim().min(1).max(80),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  // No schema default: an old body (kind only) keeps 150, a category body gets 75 (the route decides).
  radiusM: radiusM.optional(),
  window: fixedPlaceWindowSchema.nullable().default(null),
  // Time at places (spec 2026-11-29): all optional, so an older client's body stays valid.
  category: z.enum(FIXED_PLACE_CATEGORIES).optional(),
  categoryLabel: z.string().trim().min(1).max(40).nullable().optional(),
  address: z.string().trim().min(1).max(300).nullable().optional(),
  externalRef: z.string().trim().min(1).max(120).nullable().optional(),
  validFrom: localDate.nullable().optional(),
  validUntil: localDate.nullable().optional(),
};

/** The old `kind` a category travels as, so an installed Companion reads it as before. */
export const kindOfCategory = (c: FixedPlaceCategoryInput): "work" | "custom" =>
  c === "office" ? "work" : "custom";

/**
 * `kind: "home"` is parsed (so the route can answer `homeIsDerived`), never
 * accepted. `kind` may be left out when `category` names the place; a `kind`
 * that contradicts the category is refused rather than guessed.
 */
export const fixedPlaceBodySchema = z
  .object({ kind: z.enum(["work", "custom", "home"]).optional(), ...placeFields })
  .strict()
  .superRefine((b, ctx) => {
    if (b.kind === undefined && b.category === undefined) {
      ctx.addIssue({ code: "custom", path: ["kind"], message: "kind or category is required" });
    }
    if (b.kind && b.kind !== "home" && b.category && kindOfCategory(b.category) !== b.kind) {
      ctx.addIssue({ code: "custom", path: ["category"], message: "category contradicts kind" });
    }
    if (b.categoryLabel && b.category !== "other") {
      ctx.addIssue({
        code: "custom",
        path: ["categoryLabel"],
        message: "only with category other",
      });
    }
    if (b.validFrom && b.validUntil && b.validUntil < b.validFrom) {
      ctx.addIssue({
        code: "custom",
        path: ["validUntil"],
        message: "validUntil before validFrom",
      });
    }
  });

/** `POST /travtrack/places/geocode`: an address typed by the user. */
export const placeGeocodeBodySchema = z
  .object({ q: z.string().trim().min(3).max(200), lang: z.string().length(2).optional() })
  .strict();

/** `PUT /travtrack/places/home`: only the circle's size and window; its point is the home setting's. */
export const homePlaceBodySchema = z
  .object({ radiusM, window: fixedPlaceWindowSchema.nullable().default(null) })
  .strict();

export const lodgingPlaceBodySchema = z.object({ enabled: z.boolean(), radiusM }).strict();
