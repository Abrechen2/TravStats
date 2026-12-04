import { api } from "./client";

/**
 * Lend (or stop lending) the instance photo library — the admin's Immich and
 * PhotoPrism connection — to one ordinary account (sources review M4).
 */
export async function setUserPhotoLibrary(
  userId: string,
  allowed: boolean
): Promise<{ user: { id: string; allowGlobalPhotoLibrary: boolean } }> {
  const { data } = await api.put<{ user: { id: string; allowGlobalPhotoLibrary: boolean } }>(
    `/admin/users/${userId}/photo-library`,
    { allowed }
  );
  return data;
}
