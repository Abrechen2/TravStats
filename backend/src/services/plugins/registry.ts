/**
 * An account's suggestion plugins (spec 2026-11-23-plugins-and-calendar.md,
 * "Registration"): at most five, each a connection like Immich's. The secret is
 * made here (32 bytes), shown once on create and on rotate, stored encrypted and
 * never sent back. The URL follows forgejo#411: an ordinary account's must be a
 * public https address, an admin's own may name a container on the LAN.
 */
import { prisma } from "../../db";
import type { SuggestionPlugin } from "../../prisma";
import { AppError } from "../../middleware/errorHandler";
import { z } from "../../schemas/zod";
import { decryptApiKey, encryptApiKey } from "../../utils/encryption";
import {
  PrivateTargetError,
  accountMayReachPrivate,
  assertTargetAllowed,
  plainHttpAllowed,
  type TargetPolicy,
} from "../egress/privateTargets";
import { newSecret } from "./signing";
import type { PluginTarget } from "./client";
import { resolveAccountPurpose } from "../purpose/accountPurpose";
import { reconcileCustomPurposeKey } from "../purpose/customPurposes";

export const MAX_PLUGINS = 5;
export const PLUGIN_SERVICE_ID = "suggestionPlugins";
export const PRECISIONS = ["exact", "100m", "1km"] as const;
export type Precision = (typeof PRECISIONS)[number];

export const pluginCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    url: z.string().trim().min(1).max(2000),
    precision: z.enum(PRECISIONS).default("100m"),
    enabled: z.boolean().default(true),
    backfillAllowed: z.boolean().default(false),
  })
  .strict();
export const pluginUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    url: z.string().trim().min(1).max(2000).optional(),
    precision: z.enum(PRECISIONS).optional(),
    enabled: z.boolean().optional(),
    backfillAllowed: z.boolean().optional(),
    /**
     * Additive (2026-12-04): the account's purpose for this plugin's answers — a catalogue key
     * (`builtin:<key>` | `custom:<uuid>`) or a bare kind; null: each answer's own purpose.
     */
    purposeKey: z.string().trim().min(1).max(80).nullable().optional(),
  })
  .strict();

/** Days a call to a plugin is kept by the nightly retention; 0 keeps them. */
export const pluginPreferencesSchema = z
  .object({ callRetentionDays: z.number().int().min(0).max(3650) })
  .strict();

export const pluginViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  precision: z.enum(PRECISIONS),
  enabled: z.boolean(),
  backfillAllowed: z.boolean(),
  /** The account's purpose for the answers: its kind and catalogue key; null: the plugin's own. */
  purpose: z.enum(["private", "business"]).nullable(),
  purposeKey: z.string().nullable(),
  secretSet: z.boolean(),
  lastVersion: z.number().int().nullable(),
  lastOutcome: z.string().nullable(),
  lastCalledAt: z.string().nullable(),
  lastErrorAt: z.string().nullable(),
  retryAt: z.string().nullable(),
});
export type PluginView = z.infer<typeof pluginViewSchema>;

export function pluginView(p: SuggestionPlugin): PluginView {
  return {
    id: p.id,
    name: p.name,
    url: p.url,
    precision: (PRECISIONS as readonly string[]).includes(p.precision)
      ? (p.precision as Precision)
      : "100m",
    enabled: p.enabled,
    backfillAllowed: p.backfillAllowed,
    purpose: p.purpose === "private" || p.purpose === "business" ? p.purpose : null,
    purposeKey: p.purpose === "private" || p.purpose === "business" ? p.purposeKey : null,
    secretSet: Boolean(p.secretEncrypted),
    lastVersion: p.lastVersion,
    lastOutcome: p.lastOutcome,
    lastCalledAt: p.lastCalledAt?.toISOString() ?? null,
    lastErrorAt: p.lastErrorAt?.toISOString() ?? null,
    retryAt: p.retryAt?.toISOString() ?? null,
  };
}

export async function pluginPolicy(userId: string): Promise<TargetPolicy> {
  return { allowPrivate: await accountMayReachPrivate(userId) };
}

/** A plugin URL as stored: https (http only for an admin's LAN target), no credentials. */
export function normalisePluginUrl(raw: string, policy: TargetPolicy): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new AppError("invalidUrl", 400);
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash)
    throw new AppError("invalidUrl", 400);
  try {
    assertTargetAllowed(url.toString(), policy);
  } catch (error) {
    if (error instanceof PrivateTargetError)
      throw new AppError("invalidUrl", 400, "PRIVATE_TARGET");
    throw error;
  }
  if (url.protocol === "http:" && !plainHttpAllowed(url.toString(), policy))
    throw new AppError("invalidUrl", 400, "CALENDAR_HTTPS_REQUIRED");
  return url.toString();
}

export async function listPlugins(userId: string): Promise<SuggestionPlugin[]> {
  return prisma.suggestionPlugin.findMany({
    where: { userId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

export async function ownPlugin(userId: string, id: string): Promise<SuggestionPlugin> {
  const p = await prisma.suggestionPlugin.findFirst({ where: { id, userId } });
  if (!p) throw new AppError("Plugin not found", 404);
  return p;
}

export async function createPlugin(
  userId: string,
  input: z.infer<typeof pluginCreateSchema>
): Promise<{ plugin: SuggestionPlugin; secret: string }> {
  if ((await prisma.suggestionPlugin.count({ where: { userId } })) >= MAX_PLUGINS)
    throw new AppError("Too many plugins", 409, "PLUGIN_LIMIT");
  const url = normalisePluginUrl(input.url, await pluginPolicy(userId));
  const secret = newSecret();
  const plugin = await prisma.suggestionPlugin.create({
    data: {
      userId,
      name: input.name,
      url,
      precision: input.precision,
      enabled: input.enabled,
      backfillAllowed: input.backfillAllowed,
      secretEncrypted: encryptApiKey(secret)!,
    },
  });
  return { plugin, secret };
}

export async function updatePlugin(
  userId: string,
  id: string,
  input: z.infer<typeof pluginUpdateSchema>
): Promise<SuggestionPlugin> {
  const p = await ownPlugin(userId, id);
  const { purposeKey, ...rest } = input;
  const data: Record<string, unknown> = { ...rest };
  if (purposeKey !== undefined)
    Object.assign(data, await resolveAccountPurpose(userId, purposeKey));
  if (input.url !== undefined) {
    data.url = normalisePluginUrl(input.url, await pluginPolicy(userId));
    // A new address is a new plugin as far as its record goes.
    // Its announcement too: a capability like `placeName` must be declared by the new endpoint.
    Object.assign(data, {
      lastVersion: null,
      lastOutcome: null,
      retryAt: null,
      failures: 0,
      announced: null,
    });
  }
  const updated = await prisma.suggestionPlugin.update({ where: { id: p.id }, data });
  // A custom purpose deleted or re-kinded between the read and this write is settled now.
  if (typeof data.purposeKey === "string") await reconcileCustomPurposeKey(data.purposeKey);
  return data.purposeKey === undefined ? updated : ownPlugin(userId, id);
}

export async function rotateSecret(userId: string, id: string): Promise<string> {
  const p = await ownPlugin(userId, id);
  const secret = newSecret();
  await prisma.suggestionPlugin.update({
    where: { id: p.id },
    data: { secretEncrypted: encryptApiKey(secret)! },
  });
  return secret;
}

export async function deletePlugin(userId: string, id: string): Promise<void> {
  const p = await ownPlugin(userId, id);
  // Its suggestions on open findings go with it; answered findings keep what the user chose.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      DELETE FROM dawarich_stays
       WHERE user_id = ${userId} AND status = 'pending'
         AND evidence->>'createdFrom' = ${`plugin:${p.id}`}`;
    await tx.$executeRaw`
      UPDATE dawarich_stays
         SET evidence = jsonb_set(evidence, '{plugins}', COALESCE((
               SELECT jsonb_agg(e) FROM jsonb_array_elements(evidence->'plugins') e
                WHERE e->>'pluginId' <> ${p.id}), '[]'::jsonb))
       WHERE user_id = ${userId} AND status = 'pending'
         AND jsonb_typeof(evidence->'plugins') = 'array'`;
    // Nothing else may still name it: a purpose it suggested goes, and the catch-up must not
    // keep owing an answer from a plugin that no longer exists (review, rc.45).
    await tx.$executeRaw`
      UPDATE dawarich_stays
         SET evidence = evidence - ARRAY['suggestedPurpose', 'suggestedPurposeFrom', 'suggestedPurposeKey']
       WHERE user_id = ${userId} AND status = 'pending'
         AND evidence->>'suggestedPurposeFrom' = ${`plugin:${p.id}`}`;
    await tx.$executeRaw`
      UPDATE dawarich_stays
         SET evidence = CASE
               WHEN jsonb_array_length((evidence->'pluginsPending') - ${p.id}::text) = 0
                 THEN evidence - 'pluginsPending'
               ELSE jsonb_set(evidence, '{pluginsPending}', (evidence->'pluginsPending') - ${p.id}::text)
             END
       WHERE user_id = ${userId}
         AND jsonb_typeof(evidence->'pluginsPending') = 'array'
         AND (evidence->'pluginsPending') @> jsonb_build_array(${p.id}::text)`;
    await tx.suggestionPlugin.delete({ where: { id: p.id } });
  });
}

/** The address and key a call needs, the reach decided now (a demoted admin loses the LAN). */
export async function targetOf(p: SuggestionPlugin): Promise<PluginTarget> {
  const policy = await pluginPolicy(p.userId);
  return { url: p.url, secret: decryptApiKey(p.secretEncrypted) ?? "", policy };
}
