import { z } from "./zod";
import { purposeField } from "./purpose";
import { PLACE_CATEGORY_ICON_CHOICES, PLACE_CATEGORY_NAME_MAX } from "../shared/placeCategories";

/**
 * A place's category: a built-in key or the NAME of one of the user's own
 * categories. Which names exist is per user, so the route checks that
 * (`services/places/placeCategoryDefs.ts`); the schema only bounds the text.
 */
const categoryValue = z.string().trim().min(1).max(PLACE_CATEGORY_NAME_MAX);

export const createPlaceCategorySchema = z.object({
  name: z.string().trim().min(1).max(PLACE_CATEGORY_NAME_MAX),
  icon: z.enum(PLACE_CATEGORY_ICON_CHOICES).nullable().optional(),
});
import { partialForUpdate } from "./partialUpdate";
import { timeFieldSchema } from "../shared/time/timeInput";
import { linkedAssetIdParamSchema, photoSourceKindSchema } from "./immich";

/**
 * `.nullable()` on every field the editors can explicitly CLEAR — an emitted
 * `null` must round-trip as "delete this value", distinct from an omitted key
 * ("leave it alone"). Same contract lodging settled on in its finding 4.
 */
const clearableText = (max: number) => z.string().max(max).nullable().optional();

/** Strips tags the same way the lodging notes field does. */
const notesField = z
  .string()
  .max(5000)
  .transform((v) => v.replace(/<[^>]*>/g, ""))
  .nullable()
  .optional();

/**
 * `lat`/`lon` are REQUIRED on create, unlike Lodging's.
 *
 * A place that cannot be drawn defeats the domain, and every creation path
 * (search hit, map click, manual coordinates) already produces a position.
 * Making them optional here would let the UI create rows the map silently
 * drops — the class of bug where the feature "works" and the user sees
 * nothing.
 */
const latField = z.number().min(-90).max(90);
const lonField = z.number().min(-180).max(180);

const basePlaceSchema = z.object({
  countryVisitKind: z.enum(["visit", "transit"]).optional(),
  name: z.string().trim().min(1).max(200),
  /**
   * The name in the place's own script, beside a Latin `name` (forgejo#199) —
   * a picker hit's `localName`. Null clears it. Left out, a name glued from
   * both ("Seoul Station 서울역") is split on write (`geo/gluedPlaceName.ts`).
   */
  localName: clearableText(200),
  category: categoryValue.default("other"),
  lat: latField,
  lon: lonField,
  address: clearableText(300),
  city: clearableText(120),
  country: clearableText(120),
  externalRef: clearableText(200),
  notes: notesField,
  /** Free-form labels like every other domain's (forgejo#405). */
  tags: z.array(z.string().trim().max(40)).max(30).optional(),
  /**
   * Defaults to FALSE — the opposite of Lodging.visited, on purpose. The
   * dominant creation path here is "add a target to a list", and a wishlist
   * entry silently counted as visited would inflate "Orte besucht" on day one.
   * The "I was here" path must therefore say so explicitly.
   */
  visited: z.boolean().default(false),
});

export const createPlaceSchema = basePlaceSchema;

/**
 * PATCH is partial, but `lat`/`lon` stay non-nullable when present: a place
 * may be MOVED, never stripped of its position.
 */
export const updatePlaceSchema = partialForUpdate(basePlaceSchema).extend({
  lat: latField.optional(),
  lon: lonField.optional(),
});

const ratingField = z.number().int().min(1).max(5).nullable().optional();

export const createVisitSchema = z.object({
  /** Private or business; omitted leaves the stored value as it is (spec 2026-11-22-private-business-purpose). */
  purpose: purposeField,
  tripId: z.string().uuid().nullable().optional(),
  /**
   * Nullable on purpose: a visit you cannot date is still a visit.
   * `{local}` (the place's wall clock; zone from the place), `{local, zone}`,
   * `YYYY-MM-DD` for a visit known only to the day, or — from a token — an
   * offset-bearing instant (ADR 0002 D3). An offset-less string is refused.
   */
  visitedAt: timeFieldSchema({ allowDate: true, impliedPlace: true }).nullable().optional(),
  orderIdx: z.number().int().min(0).max(10000).optional(),
  notes: notesField,
  rating: ratingField,
});

export const updateVisitSchema = createVisitSchema.partial().extend({
  /**
   * Moves the visit to another of the account's places (rc.52: a visit on a wrongly merged
   * place). The visit keeps its id, so its photos, documents and costs stay with it.
   */
  placeId: z.string().uuid().optional(),
});

/**
 * List query. `visited` is a tri-state on the wire — absent means "everything",
 * which is what the list page shows by default so a wishlist entry is never
 * invisible in the one view that is supposed to contain it.
 */
export const placeQuerySchema = z.object({
  q: z.string().max(200).optional(),
  category: categoryValue.optional(),
  country: z.string().max(120).optional(),
  visited: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  tripId: z.string().uuid().optional(),
  /** Only places with a visit that happened in this year (shared/placeCounting). */
  year: z.coerce.number().int().min(1900).max(2200).optional(),
  sortBy: z
    .enum(["name", "city", "category", "visitCount", "lastVisit", "createdAt"])
    .default("name"),
  sortOrder: z.enum(["asc", "desc"]).default("asc"),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreatePlaceInput = z.infer<typeof createPlaceSchema>;
export type UpdatePlaceInput = z.infer<typeof updatePlaceSchema>;
export type CreateVisitInput = z.infer<typeof createVisitSchema>;
export type UpdateVisitInput = z.infer<typeof updateVisitSchema>;
export type PlaceQueryInput = z.infer<typeof placeQuerySchema>;

/** Suggestions of each kind a visit is offered, and picks it accepts at once. */
export const VISIT_PHOTO_SUGGESTION_CAP = 24;

/** What the user picked from a visit's photo suggestions. */
export const linkPicksSchema = z
  .object({
    tripPhotoIds: z.array(z.string().uuid()).max(VISIT_PHOTO_SUGGESTION_CAP).default([]),
    assetIds: z.array(linkedAssetIdParamSchema).max(VISIT_PHOTO_SUGGESTION_CAP).default([]),
    /** Source of `assetIds`; Immich when absent, as for every client before PhotoPrism. */
    provider: photoSourceKindSchema.default("immich"),
  })
  .strict();

/** The place page's lead photograph; null returns it to "the first one". */
export const placeCoverSchema = z.object({ photoId: z.string().uuid().nullable() }).strict();

/** Which of the two places a merged value comes from (forgejo#232). */
const mergePick = z.enum(["target", "source"]);

/**
 * `POST /places/:id/merge` — `:id` is the place that stays (the target), and
 * `sourceId` the duplicate that is folded into it and then deleted.
 *
 * Every master-data group is picked EXPLICITLY; nothing is chosen for the user
 * on the server. The address travels as one group (street, city, country) so
 * a merge cannot assemble an address neither place had. Notes may keep both.
 * Not a choice: `visited` — a place one of the two had been to stays visited.
 */
export const mergePlaceSchema = z
  .object({
    sourceId: z.string().uuid(),
    fields: z
      .object({
        name: mergePick,
        localName: mergePick,
        category: mergePick,
        position: mergePick,
        address: mergePick,
        notes: z.enum(["target", "source", "both"]),
      })
      .strict(),
  })
  .strict();

export type MergePlaceInput = z.infer<typeof mergePlaceSchema>;
