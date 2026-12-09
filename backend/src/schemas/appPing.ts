import { z } from "./zod";

/**
 * Body of `POST /api/v1/app-ping`: the Companion's anonymous usage ping (companion#68),
 * relayed to the stats receiver's `POST /v1/app-ping`. The schema mirrors the receiver's
 * contract key for key and is strict, so a field the contract does not name can never be
 * forwarded — the privacy promise of the ping is held here, not only in the app.
 */
export const APP_PING_FEATURES = [
  "capture",
  "originals",
  "offline_maps",
  "cockpit",
  "flight_recording",
  "widgets",
  "sharing",
  "globe",
  "journal",
  "trip_day",
] as const;

export const appPingSchema = z
  .object({
    install_id: z.string().min(1).max(100),
    app_version: z.string().min(1).max(40),
    platform: z.enum(["ios", "android"]),
    locale: z.enum(["de", "en"]),
    paired: z.boolean(),
    features_used: z.array(z.enum(APP_PING_FEATURES)).max(APP_PING_FEATURES.length),
    location_enabled: z.boolean(),
    push_enabled: z.boolean(),
    reported_at: z.string().datetime(),
  })
  .strict();

export type AppPingInput = z.infer<typeof appPingSchema>;

/**
 * Body of `DELETE /api/v1/app-ping`: the consent withdrawal. Relayed to the receiver's
 * `DELETE /v1/app-install/{id}`, so the id is held to path-safe characters here.
 */
export const appPingEraseSchema = z
  .object({ install_id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/) })
  .strict();
