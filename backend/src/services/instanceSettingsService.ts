/**
 * Instance settings service — reads configuration from AdminSettings (DB)
 * with a transitional ENV fallback.
 *
 * The DB row is authoritative once an admin has set it via the UI. ENV is
 * only consulted when the column is unset, so migrating from the v0.x
 * "all config via env" deployments works without an explicit import step.
 */

import type { Request } from "express";

import { prisma } from "../db";
import {
  DEFAULT_COUNTRY_TIER,
  parseCountryTier,
  type CountryTier,
} from "../shared/countryEvidence";
import { encryptApiKey, decryptApiKey } from "../utils/encryption";
import logger from "../utils/logger";
import { ensureAdminSettingsRow } from "./adminSettingsRow";
import { assertInstanceSecretsFollowEndpoint } from "./externalServices/credentialBinding";
import { deleteAllShareLinks } from "./shareLinks/deleteAll";

// Public geocoder instances used when neither the DB column nor the
// matching ENV var is set. See `resolveGeocoderUrls()`.
export const DEFAULT_PHOTON_URL = "https://photon.komoot.io";
export const DEFAULT_NOMINATIM_URL = "https://nominatim.openstreetmap.org";

export interface InstanceSettings {
  instanceName: string;
  maxUsers: number;
  allowRegistration: boolean;
  frontendUrl: string | null;
  publicUrl: string | null;
  lanUrl: string | null;
  /**
   * WebAuthn relying-party identity. `webauthnRpId` is a bare domain, never a
   * URL, and a credential is bound to it forever. `webauthnOrigins` are the
   * full origins the browser may be on; the first is the primary. Both are
   * empty/null until an admin sets them, which is what makes passkeys report
   * themselves as "not configured" rather than guessing from the Host header.
   */
  webauthnRpId: string | null;
  webauthnOrigins: string[];
  /**
   * Geocoder base URLs. Always resolved to a usable value (DB > ENV >
   * public default) — unlike `frontendUrl`/`publicUrl`/`lanUrl` there is no
   * "unset" state a caller needs to handle.
   */
  photonUrl: string;
  nominatimUrl: string;
  /**
   * Instance-level beta gate — ON on RC/Beta servers, OFF on production.
   * Reveals features that are unfinished or not yet useful (registry:
   * `frontend/src/config/betaFeatures.ts`). Admin-settable only, via
   * PUT /api/v1/admin/instance-settings.
   *
   * NOTE: this is a *visibility* flag, not an authorisation boundary. The
   * endpoints behind the gated features (trip AI summary, /pairing/*) stay
   * reachable for any authenticated user regardless of its value — that is
   * deliberate, so the owner can still pair a phone while the UI is hidden.
   */
  betaFeaturesEnabled: boolean;
  /**
   * The instance's STARTING POINT for "a country counts as visited from …" —
   * one of `COUNTRY_TIERS` (spec §3.2). Any user may override it in their own
   * settings; this is what applies until they do, and what a fresh account
   * gets without having to decide anything.
   *
   * No ENV fallback, same as `betaFeaturesEnabled`: the column always holds a
   * value. Resolution for an actual user is
   * `services/countryThresholdResolver.ts`, never this field read alone.
   */
  countryThreshold: CountryTier;
  /**
   * Which third parties the rail train-number lookup may ask (spec
   * 2026-09-25-rail-domain): Transitous and db-rest. Both ON by default — the
   * lookup runs only when a user presses its button — and admin-settable only.
   */
  railTransitousEnabled: boolean;
  railDbRestEnabled: boolean;
  /**
   * Base URL of a self-hosted OpenRailRouting, or null (the default): off.
   * No ENV fallback — a rail line routed on a host nobody configured in the
   * admin page would be a line nobody can explain.
   */
  railRoutingUrl: string | null;
  /**
   * Whether the instance may ask open data services on its users' behalf
   * (Open-Meteo, Wikipedia/Wikidata, OpenStreetMap Overpass). OFF by default:
   * every call sends a place and a date to a third party. Admin-settable only.
   */
  openDataEnabled: boolean;
  /**
   * May operator marks be looked up on Wikidata / Wikimedia Commons, server
   * side (forgejo#323). ON by default: only a company name leaves the
   * instance, never a place or a date. Admin-settable only.
   */
  operatorLogosOpenDataEnabled: boolean;
  /**
   * May a rate the ECB cannot serve come from the keyless jsDelivr currency
   * dataset, and may the server ask GitHub for new releases. Both ON by default,
   * expert switches under the master switch (settings v3, owner 2026-11-12).
   */
  fxCdnFallbackEnabled: boolean;
  updateCheckEnabled: boolean;
  /**
   * Whether users may create public share links (forgejo#281). OFF by default:
   * a link hands travel data to anyone holding the URL. Switching it off
   * deletes every link (`updateInstanceSettings`). Admin-settable only.
   */
  shareLinksEnabled: boolean;
  /**
   * Master switch "the server may ask external services" (settings v3). It gates
   * the six columns named in `services/internetGate.ts`; they keep their own values.
   */
  internetEnabled: boolean;
}

export interface WebDAVSettings {
  enabled: boolean;
  url: string | null;
  username: string | null;
  password: string | null;
  backupPath: string;
}

/** Single row — ensure it exists and return it.
 *
 *  The read comes first and answers on its own in every case but a genuinely
 *  fresh instance: this runs on ordinary requests, and taking a lock to learn
 *  that a row has existed for months would be a transaction per page load. */
export async function ensureAdminSettings() {
  const existing = await prisma.adminSettings.findFirst({ orderBy: { id: "asc" } });
  if (existing) return existing;
  await ensureAdminSettingsRow();
  return prisma.adminSettings.findFirstOrThrow({ orderBy: { id: "asc" } });
}

/**
 * Instance-level settings (name, user caps, registration, invite URL).
 * Reads the DB row; falls back to ENV for any field that is still unset.
 */
export async function getInstanceSettings(): Promise<InstanceSettings> {
  const row = await ensureAdminSettings();

  return {
    instanceName: row.instanceName ?? process.env.INSTANCE_NAME ?? "TravStats",
    maxUsers: row.maxUsers ?? parseInt(process.env.MAX_USERS ?? "10", 10),
    allowRegistration: row.allowRegistration ?? process.env.ALLOW_REGISTRATION === "true",
    frontendUrl:
      row.frontendUrl ??
      process.env.FRONTEND_URL ??
      process.env.CORS_ORIGIN?.split(",")[0]?.trim() ??
      null,
    publicUrl: row.publicUrl ?? process.env.PUBLIC_URL ?? null,
    lanUrl: row.lanUrl ?? process.env.LAN_URL ?? null,
    webauthnRpId: row.webauthnRpId ?? null,
    webauthnOrigins: row.webauthnOrigins ?? [],
    photonUrl: row.photonUrl ?? DEFAULT_PHOTON_URL,
    nominatimUrl: row.nominatimUrl ?? DEFAULT_NOMINATIM_URL,
    // Non-nullable column (default false) — no ENV fallback on purpose: an
    // instance is either flagged beta by an admin or it is not.
    betaFeaturesEnabled: row.betaFeaturesEnabled,
    // TEXT column, so a value written by an older build or edited by hand can
    // fail to be a tier. `parseCountryTier` answers null then and the instance
    // counts the normal way — an unreadable setting must never leave the
    // headline filtering against a rank that does not exist.
    countryThreshold: parseCountryTier(row.countryThreshold) ?? DEFAULT_COUNTRY_TIER,
    openDataEnabled: row.openDataEnabled,
    operatorLogosOpenDataEnabled: row.operatorLogosOpenDataEnabled,
    fxCdnFallbackEnabled: row.fxCdnFallbackEnabled,
    updateCheckEnabled: row.updateCheckEnabled,
    shareLinksEnabled: row.shareLinksEnabled,
    internetEnabled: row.internetEnabled,
    railTransitousEnabled: row.railTransitousEnabled,
    railDbRestEnabled: row.railDbRestEnabled,
    railRoutingUrl: row.railRoutingUrl ?? null,
  };
}

/**
 * Patch input allows explicit `null` for `photonUrl`/`nominatimUrl` (meaning
 * "clear the DB override, fall back to ENV/default") even though the
 * resolved `InstanceSettings` output is always a non-null string.
 */
type InstanceSettingsPatch = Partial<Omit<InstanceSettings, "photonUrl" | "nominatimUrl">> & {
  photonUrl?: string | null;
  nominatimUrl?: string | null;
};

export async function updateInstanceSettings(
  patch: InstanceSettingsPatch
): Promise<InstanceSettings> {
  const row = await ensureAdminSettings();
  await prisma.adminSettings.update({
    where: { id: row.id },
    data: {
      ...(patch.instanceName !== undefined && {
        instanceName: patch.instanceName || null,
      }),
      ...(patch.maxUsers !== undefined && { maxUsers: patch.maxUsers }),
      ...(patch.allowRegistration !== undefined && {
        allowRegistration: patch.allowRegistration,
      }),
      ...(patch.frontendUrl !== undefined && {
        frontendUrl: patch.frontendUrl || null,
      }),
      ...(patch.publicUrl !== undefined && {
        publicUrl: patch.publicUrl || null,
      }),
      ...(patch.lanUrl !== undefined && {
        lanUrl: patch.lanUrl || null,
      }),
      ...(patch.webauthnRpId !== undefined && {
        webauthnRpId: patch.webauthnRpId || null,
      }),
      // An empty array is a meaningful value here (it turns passkeys off), so
      // this cannot collapse to `|| null` the way the string fields do.
      ...(patch.webauthnOrigins !== undefined && {
        webauthnOrigins: patch.webauthnOrigins,
      }),
      ...(patch.photonUrl !== undefined && {
        photonUrl: patch.photonUrl || null,
      }),
      ...(patch.nominatimUrl !== undefined && {
        nominatimUrl: patch.nominatimUrl || null,
      }),
      ...(patch.betaFeaturesEnabled !== undefined && {
        betaFeaturesEnabled: patch.betaFeaturesEnabled,
      }),
      ...(patch.countryThreshold !== undefined && {
        countryThreshold: patch.countryThreshold,
      }),
      ...(patch.openDataEnabled !== undefined && {
        openDataEnabled: patch.openDataEnabled,
      }),
      ...(patch.operatorLogosOpenDataEnabled !== undefined && {
        operatorLogosOpenDataEnabled: patch.operatorLogosOpenDataEnabled,
      }),
      ...(patch.fxCdnFallbackEnabled !== undefined && {
        fxCdnFallbackEnabled: patch.fxCdnFallbackEnabled,
      }),
      ...(patch.updateCheckEnabled !== undefined && {
        updateCheckEnabled: patch.updateCheckEnabled,
      }),
      ...(patch.shareLinksEnabled !== undefined && {
        shareLinksEnabled: patch.shareLinksEnabled,
      }),
      ...(patch.internetEnabled !== undefined && {
        internetEnabled: patch.internetEnabled,
      }),
      ...(patch.railTransitousEnabled !== undefined && {
        railTransitousEnabled: patch.railTransitousEnabled,
      }),
      ...(patch.railDbRestEnabled !== undefined && {
        railDbRestEnabled: patch.railDbRestEnabled,
      }),
      ...(patch.railRoutingUrl !== undefined && {
        railRoutingUrl: patch.railRoutingUrl || null,
      }),
    },
  });
  // Off means gone: an admin who switches public links off — perhaps because
  // one leaked — must not get the old links back by switching on again
  // (design 2026-10-10-share-links §2, T7).
  if (patch.shareLinksEnabled === false) {
    await deleteAllShareLinks("instance switch turned off");
  }
  logger.info({
    operation: "instance_settings_updated",
    fields: Object.keys(patch),
  });
  return getInstanceSettings();
}

/**
 * Single source of truth for resolving geocoder endpoints — consumed by
 * `services/geo/nominatim.ts` (one-shot reverse/forward geocode) and the
 * Photon search service (Task 2). Delegates entirely to
 * `getInstanceSettings()` so the DB > ENV > default resolution order never
 * drifts between the two callers.
 */
export async function resolveGeocoderUrls(): Promise<{
  photonUrl: string;
  nominatimUrl: string;
}> {
  const { photonUrl, nominatimUrl } = await getInstanceSettings();
  return { photonUrl, nominatimUrl };
}

/**
 * Resolve the base URL the mobile app (or any external client) should use to
 * reach this instance. Prefers the admin-configured `publicUrl`; falls back to
 * the origin derived from the incoming request (protocol + host) so a fresh
 * deployment that hasn't set the field still hands out a usable address.
 *
 * The returned value never carries a trailing slash.
 */
export async function getPublicBaseUrl(req: Request): Promise<string> {
  const { publicUrl } = await getInstanceSettings();
  if (publicUrl) return publicUrl.replace(/\/+$/, "");

  // `req.protocol` already honours `trust proxy` (set in index.ts) so it
  // reflects the X-Forwarded-Proto from nginx rather than the internal http.
  const host = req.get("host") ?? `localhost:${process.env.PORT ?? "8000"}`;
  return `${req.protocol}://${host}`.replace(/\/+$/, "");
}

/**
 * WebDAV sync settings. Password is AES-GCM encrypted at rest and decrypted
 * only when the caller actually needs it (connection tests, uploads).
 */
export async function getWebDAVSettings(): Promise<WebDAVSettings> {
  const row = await ensureAdminSettings();

  const dbPasswordEncrypted = row.webdavPasswordEncrypted;
  const dbPassword = dbPasswordEncrypted ? decryptApiKey(dbPasswordEncrypted) : null;

  return {
    enabled: row.webdavSyncEnabled ?? false,
    url: row.webdavUrl ?? null,
    username: row.webdavUsername ?? null,
    password: dbPassword,
    backupPath: row.webdavBackupPath || "/TravStats/backups/",
  };
}

/**
 * "On when the address is entered" (settings v3 S6, Part A principle 3): the
 * instance WebDAV copy has no switch of its own any more. A save that leaves
 * address, user and password all present turns the sync on, unless the caller
 * names `enabled` itself (the API still accepts it). An install that saved
 * these fields earlier with the switch off is not touched until its next save.
 */
export function webdavTurnsOnWhenComplete(
  stored: { webdavUrl?: unknown; webdavUsername?: unknown; webdavPasswordEncrypted?: unknown },
  patch: { webdavUrl?: unknown; webdavUsername?: unknown; webdavPasswordEncrypted?: unknown }
): boolean {
  const touched =
    patch.webdavUrl !== undefined ||
    patch.webdavUsername !== undefined ||
    patch.webdavPasswordEncrypted !== undefined;
  if (!touched) return false;
  const pick = (k: "webdavUrl" | "webdavUsername" | "webdavPasswordEncrypted") =>
    patch[k] !== undefined ? patch[k] : stored[k];
  return Boolean(pick("webdavUrl") && pick("webdavUsername") && pick("webdavPasswordEncrypted"));
}

export async function updateWebDAVSettings(
  patch: Partial<Omit<WebDAVSettings, "password">> & {
    password?: string | null;
  }
): Promise<WebDAVSettings> {
  const row = await ensureAdminSettings();

  const nextPasswordEncrypted =
    patch.password === undefined
      ? undefined
      : patch.password === null || patch.password === ""
        ? null
        : encryptApiKey(patch.password);

  const columns = {
    ...(patch.url !== undefined && { webdavUrl: patch.url || null }),
    ...(patch.username !== undefined && { webdavUsername: patch.username || null }),
    ...(nextPasswordEncrypted !== undefined && { webdavPasswordEncrypted: nextPasswordEncrypted }),
  };
  // The stored password was entered for one server and login (sources review M1).
  assertInstanceSecretsFollowEndpoint("admin", columns, row as unknown as Record<string, unknown>);
  await prisma.adminSettings.update({
    where: { id: row.id },
    data: {
      ...columns,
      ...(patch.enabled !== undefined
        ? { webdavSyncEnabled: patch.enabled }
        : webdavTurnsOnWhenComplete(row, columns) && { webdavSyncEnabled: true }),
      ...(patch.backupPath !== undefined && {
        webdavBackupPath: patch.backupPath || "/TravStats/backups/",
      }),
    },
  });
  logger.info({
    operation: "webdav_settings_updated",
    fields: Object.keys(patch),
  });
  return getWebDAVSettings();
}
