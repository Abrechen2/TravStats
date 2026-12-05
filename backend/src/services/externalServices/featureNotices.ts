/**
 * One-time notices for the features that read or send personal data (mail
 * intake, calendar source, suggestion plugin, photo library, location
 * recording). The web app shows a short "what is read, where it is stored,
 * what leaves the server" dialog the first time an account switches such a
 * feature on, or opens its settings while it is already on, and stores the
 * acknowledgement here, per account and feature.
 *
 * This is a UX step and nothing else: no route reads it to allow or refuse
 * anything. The server-side gates (admin switches, `useConsent.ts`) stay what
 * decides, and nothing here replaces them.
 */
import { loadPrefs, updatePrefs } from "./policy";

export const FEATURE_NOTICE_IDS = ["mail", "calendar", "plugin", "photos", "location"] as const;
export type FeatureNoticeId = (typeof FEATURE_NOTICE_IDS)[number];

/** The acknowledged ids with their time; an id this build does not know is not listed. */
export async function listAcknowledgedNotices(
  userId: string
): Promise<Record<string, { at: string }>> {
  const stored = (await loadPrefs(userId)).acknowledgedNotices;
  const known: Record<string, { at: string }> = {};
  for (const id of FEATURE_NOTICE_IDS) if (stored[id]) known[id] = stored[id];
  return known;
}

/** Idempotent: a second acknowledgement keeps the first time. */
export async function acknowledgeNotice(userId: string, id: FeatureNoticeId): Promise<void> {
  await updatePrefs(userId, (prefs) => ({
    ...prefs,
    acknowledgedNotices: prefs.acknowledgedNotices[id]
      ? prefs.acknowledgedNotices
      : { ...prefs.acknowledgedNotices, [id]: { at: new Date().toISOString() } },
  }));
}
