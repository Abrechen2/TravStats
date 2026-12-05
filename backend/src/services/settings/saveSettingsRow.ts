import { prisma } from "../../db";
import type { Prisma } from "../../prisma";
import { profileZoneFromSettings } from "../../shared/time/profileZone";
import { recordHomeZoneIn } from "./homeZoneSpans";

/**
 * Upserts an account's settings row and dates a changed home zone in the same transaction
 * (ADR 0004): the new zone never re-cuts the past, and a failed record leaves the old setting
 * in place.
 */
export function saveSettingsRow(
  userId: string,
  data: Pick<Prisma.UserSettingsUpsertArgs, "update" | "create">
) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.userSettings.upsert({ where: { userId }, ...data });
    const savedZone = profileZoneFromSettings(row.data);
    if (savedZone.source === "profile") await recordHomeZoneIn(tx, userId, savedZone.zone);
    return row;
  });
}
