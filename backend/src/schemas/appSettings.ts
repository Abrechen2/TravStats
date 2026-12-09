import { z } from "./zod";

/**
 * Zod schema for the app-settings backup/sync routes
 * (`/api/v1/app-settings`).
 *
 * The mobile app stores an opaque JSON "preferences" blob (units, date /
 * time formats, …) so a re-paired or new device can auto-restore the
 * user's app settings. The server treats `prefs` as an opaque object — it
 * never inspects the contents — but it DOES enforce that the top level is a
 * JSON object (not an array, string, number, null) and stays under a sane
 * size cap so a single user can't park megabytes in the row.
 *
 * PAT / device identity are NEVER part of this blob.
 */

/**
 * Maximum serialized size of the prefs blob, in bytes. App preferences are
 * a handful of flags and format strings — 32 KB is generous headroom while
 * still rejecting accidental or malicious bloat.
 */
export const APP_PREFS_MAX_BYTES = 32 * 1024;

/**
 * A recursive JSON value. Used so the prefs object can nest arbitrarily
 * while still being validated as well-formed JSON (no functions, undefined,
 * etc. — those can't survive a JSON round-trip anyway).
 */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ])
);

/**
 * The top level MUST be a plain JSON object — arrays and primitives are
 * rejected so the stored shape is predictable for the client.
 */
const prefsObjectSchema = z
  .record(z.string(), jsonValueSchema)
  .refine((value) => Buffer.byteLength(JSON.stringify(value), "utf8") <= APP_PREFS_MAX_BYTES, {
    message: `prefs exceeds ${APP_PREFS_MAX_BYTES} bytes`,
  });

/** Bounds for the scout ignore lists and the per-device switches. */
export const SCOUT_IGNORED_MAX_ITEMS = 5000;
export const SCOUT_IGNORED_MAX_ID_LENGTH = 200;
export const DEVICE_SWITCHES_MAX_KEYS = 100;
export const DEVICE_SWITCH_KEY_MAX_LENGTH = 100;

const scoutIgnoredSchema = z
  .array(z.string().min(1).max(SCOUT_IGNORED_MAX_ID_LENGTH))
  .max(SCOUT_IGNORED_MAX_ITEMS);

const deviceSwitchesSchema = z
  .record(z.string().min(1).max(DEVICE_SWITCH_KEY_MAX_LENGTH), z.boolean())
  .refine((value) => Object.keys(value).length <= DEVICE_SWITCHES_MAX_KEYS, {
    message: `deviceSwitches exceeds ${DEVICE_SWITCHES_MAX_KEYS} keys`,
  });

/**
 * PUT body. `prefs` and the three scout fields are each optional but at least one must be
 * named; a field the body leaves out is never touched, so an older app (prefs only) cannot
 * wipe the lists and a newer one can write them alone. `updatedAt` is optional: when the
 * client supplies it, the server honours it (last-write-wins from the device's clock);
 * otherwise the server stamps `now()`.
 */
export const putAppSettingsSchema = z
  .object({
    prefs: prefsObjectSchema.optional(),
    photoScoutIgnored: scoutIgnoredSchema.optional(),
    screenshotScoutIgnored: scoutIgnoredSchema.optional(),
    deviceSwitches: deviceSwitchesSchema.optional(),
    updatedAt: z.string().datetime().optional(),
  })
  .refine(
    (v) =>
      v.prefs !== undefined ||
      v.photoScoutIgnored !== undefined ||
      v.screenshotScoutIgnored !== undefined ||
      v.deviceSwitches !== undefined,
    { message: "prefs or a scout field is required" }
  );

export type PutAppSettingsInput = z.infer<typeof putAppSettingsSchema>;
