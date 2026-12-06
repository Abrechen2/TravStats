/**
 * The update notes of the readiness catalogue (spec 2026-11-14 §3.2), split out of
 * `readinessCatalogue.ts` to stay under the file-size limit and re-exported from it. Mirrored
 * byte-identically in `backend/src/shared/` and `frontend/src/shared/`.
 */
import type { CheckId, ReadinessScope } from "./readinessCatalogue";

export const NOTE_IDS = [
  "2.8.0.settingsRemoved",
  "2.8.0.backupsAlwaysOn",
  "2.8.0.retentionScheduledOnly",
  "2.8.0.friendsMerged",
  "2.8.0.externalServicesMoved",
  "2.8.0.ownServersPublic",
  "2.9.0.travelLocalDay",
] as const;
export type NoteId = (typeof NOTE_IDS)[number];

export type NoteAction =
  | { readonly kind: "check"; readonly checkId: CheckId }
  | { readonly kind: "address"; readonly address: string };

export interface NoteCatalogueEntry {
  readonly id: NoteId;
  /** The release that introduced the change (a final version, `X.Y.Z`). */
  readonly version: string;
  readonly audience: ReadinessScope;
  /** i18n keys, namespace `readiness`. */
  readonly beforeKey: string;
  readonly afterKey: string;
  /** Exactly one of `action` and `noActionReason` is set. */
  readonly action: NoteAction | null;
  readonly noActionReason: string | null;
}

const n = (e: NoteCatalogueEntry): NoteCatalogueEntry => e;

export const NOTE_CATALOGUE: readonly NoteCatalogueEntry[] = [
  n({
    id: "2.8.0.settingsRemoved",
    version: "2.8.0",
    audience: "admin",
    beforeKey: "notes.v280SettingsRemoved.before",
    afterKey: "notes.v280SettingsRemoved.after",
    action: null,
    noActionReason:
      "The removed switches have no replacement choice; the behaviour they gated is now fixed.",
  }),
  n({
    id: "2.8.0.backupsAlwaysOn",
    version: "2.8.0",
    audience: "admin",
    beforeKey: "notes.v280BackupsAlwaysOn.before",
    afterKey: "notes.v280BackupsAlwaysOn.after",
    action: { kind: "check", checkId: "admin.backup" },
    noActionReason: null,
  }),
  n({
    id: "2.8.0.retentionScheduledOnly",
    version: "2.8.0",
    audience: "admin",
    beforeKey: "notes.v280RetentionScheduledOnly.before",
    afterKey: "notes.v280RetentionScheduledOnly.after",
    action: { kind: "address", address: "/settings/sicherungen" },
    noActionReason: null,
  }),
  n({
    id: "2.8.0.friendsMerged",
    version: "2.8.0",
    audience: "user",
    beforeKey: "notes.v280FriendsMerged.before",
    afterKey: "notes.v280FriendsMerged.after",
    action: null,
    noActionReason: "Merged automatically on upgrade; nothing shared so far is lost.",
  }),
  n({
    id: "2.8.0.externalServicesMoved",
    version: "2.8.0",
    audience: "admin",
    beforeKey: "notes.v280ExternalServicesMoved.before",
    afterKey: "notes.v280ExternalServicesMoved.after",
    action: { kind: "address", address: "/settings/dienste" },
    noActionReason: null,
  }),
  n({
    id: "2.8.0.ownServersPublic",
    version: "2.8.0",
    audience: "user",
    beforeKey: "notes.v280OwnServersPublic.before",
    afterKey: "notes.v280OwnServersPublic.after",
    action: { kind: "address", address: "/settings/dienstek" },
    noActionReason: null,
  }),
  n({
    id: "2.9.0.travelLocalDay",
    version: "2.9.0",
    audience: "user",
    beforeKey: "notes.v290TravelLocalDay.before",
    afterKey: "notes.v290TravelLocalDay.after",
    action: null,
    noActionReason:
      "Re-cut automatically on upgrade for the whole history; there is no choice to make.",
  }),
];
