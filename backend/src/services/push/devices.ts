import { prisma } from "../../db";
import type { DevicePush, Prisma } from "../../prisma";

type Endpoint = Pick<DevicePush, "platform" | "token" | "apnsEnvironment">;

/** Older iOS registrations without an environment use the production relay. */
export function endpointKey(device: Endpoint): string {
  const environment = device.platform === "ios" ? (device.apnsEnvironment ?? "production") : null;
  return JSON.stringify([device.platform, environment, device.token]);
}

/**
 * Older servers allowed the same address to belong to multiple pairings.
 * Fail closed until the phone registers again, even if the other account is
 * muted or inactive. Check the addresses in one batch, never once per phone.
 */
export async function exclusivePushDevices({ where }: { where: Prisma.DevicePushWhereInput }) {
  const candidates = await prisma.devicePush.findMany({
    where: { ...where, needsRegistration: false },
  });
  if (!candidates.length) return [];
  const registrations = await prisma.devicePush.findMany({
    where: { token: { in: candidates.map((device) => device.token) } },
    select: { apiTokenId: true, token: true, platform: true, apnsEnvironment: true },
  });
  const owners = new Map<string, string | null>();
  for (const device of registrations) {
    const key = endpointKey(device);
    owners.set(key, owners.has(key) ? null : device.apiTokenId);
  }
  return candidates.filter((device) => owners.get(endpointKey(device)) === device.apiTokenId);
}

/**
 * Push registrations of paired phones (TravStats#156).
 *
 * Revoking a pairing token is soft (`revokedAt`), so the `device_push`
 * cascade only fires on a hard delete. Every revoke path calls
 * {@link forgetPushForTokens} in the same request, so a revoked phone is
 * never notified again.
 */
export async function forgetPushForTokens(tokenIds: readonly string[]): Promise<number> {
  if (tokenIds.length === 0) return 0;
  const { count } = await prisma.devicePush.deleteMany({
    where: { apiTokenId: { in: [...tokenIds] } },
  });
  return count;
}

/** Whether this server's admin has switched push on — the phone shows why nothing arrives otherwise. */
export async function serverPushEnabled(): Promise<boolean> {
  const settings = await prisma.adminSettings.findFirst({
    orderBy: { id: "asc" },
    select: { pushEnabled: true },
  });
  return settings?.pushEnabled === true;
}
