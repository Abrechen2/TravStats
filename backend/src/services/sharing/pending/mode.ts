import type { DbTransaction } from "../../../db";
import { prisma } from "../../../db";

/**
 * "Änderungen geteilter Reisen" (owner, 2026-11-28): whether another member's change to a linked
 * trip waits for the account's confirmation (`confirm`, the default) or is applied at once
 * (`auto`, the behaviour before rc.52).
 *
 * An account without a stored choice gets the instance default. That is `confirm`; the test
 * setup sets `SHARE_CHANGES_DEFAULT_MODE=auto` so the many suites written against the old
 * behaviour keep testing it, and the pending suites clear it to test the real default.
 */
export type ShareChangesMode = "confirm" | "auto";

export const SHARE_CHANGES_MODES: readonly ShareChangesMode[] = ["confirm", "auto"];

const isMode = (v: unknown): v is ShareChangesMode =>
  typeof v === "string" && (SHARE_CHANGES_MODES as readonly string[]).includes(v);

export function defaultShareChangesMode(): ShareChangesMode {
  const env = process.env.SHARE_CHANGES_DEFAULT_MODE;
  return isMode(env) ? env : "confirm";
}

export async function shareChangesMode(
  userId: string,
  c: DbTransaction | typeof prisma = prisma
): Promise<{ mode: ShareChangesMode; explicit: boolean }> {
  const row = await c.userSettings.findUnique({
    where: { userId },
    select: { shareChangesMode: true },
  });
  const stored = row?.shareChangesMode;
  return isMode(stored)
    ? { mode: stored, explicit: true }
    : { mode: defaultShareChangesMode(), explicit: false };
}

/** Whether `userId` holds another member's changes for confirmation. */
export async function holdsChanges(c: DbTransaction, userId: string): Promise<boolean> {
  return (await shareChangesMode(userId, c)).mode === "confirm";
}

export async function setShareChangesMode(userId: string, mode: ShareChangesMode): Promise<void> {
  await prisma.userSettings.upsert({
    where: { userId },
    update: { shareChangesMode: mode },
    create: { userId, data: {}, shareChangesMode: mode },
  });
}
