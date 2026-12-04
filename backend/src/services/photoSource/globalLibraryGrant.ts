/**
 * Whether an account may use the admin's instance-wide photo library
 * (Immich / PhotoPrism global connection). Sources review M4, 2026-12-04:
 * "global" used to mean "every account sees the admin's photos", which holds on
 * a family instance and fails the day registration opens. An admin account
 * always may; an ordinary account only when the admin switched
 * `allowGlobalPhotoLibrary` on for it. An account's OWN connection is not
 * affected — this gate sits only in front of the global tier.
 */
import { prisma } from "../../db";

/** The catalogue ids whose instance tier is the admin's photo library. */
export const GLOBAL_PHOTO_LIBRARY_SERVICE_IDS: readonly string[] = ["immich", "photoprism"];

export interface PhotoLibraryCaller {
  isAdmin: boolean;
  allowGlobalPhotoLibrary: boolean;
}

export function callerMayUseGlobalPhotoLibrary(caller: PhotoLibraryCaller | null): boolean {
  return !!caller && (caller.isAdmin || caller.allowGlobalPhotoLibrary);
}

export async function mayUseGlobalPhotoLibrary(userId: string): Promise<boolean> {
  const caller = await prisma.user.findUnique({
    where: { id: userId },
    select: { isAdmin: true, allowGlobalPhotoLibrary: true },
  });
  return callerMayUseGlobalPhotoLibrary(caller);
}
