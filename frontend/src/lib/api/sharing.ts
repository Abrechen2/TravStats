import { api } from "./client";
import type {
  LinkableCompanion,
  LinkableCompanionList,
  ShareConsent,
  ShareConsentList,
  ShareNotice,
  ReceivedTrips,
  ResyncResult,
  ShareResult,
  TripSharing,
} from "../../types/sharing";
import type { PendingDecision, PendingItem, ShareChangesMode } from "../../types/sharingPending";
import type { BusinessHoldTrip, BusinessMode } from "../../types/sharingBusiness";

/**
 * Shared trips (`/api/v1/sharing`). Enveloped (`{success, data}`), per
 * `docs/adr/0001-api-response-shape.md`. A failure is thrown as the axios
 * error; `sharingErrorKey` turns its code into the sentence the user sees.
 */

interface Envelope<T> {
  success: boolean;
  data: T;
}

const enc = encodeURIComponent;

/** "Orte teilen" / "Dokumente teilen" for one sharing person (2026-11-29). */
export interface ShareTypePrefs {
  places: boolean;
  documents: boolean;
}
export type ShareTypePerson = { kind: "local"; id: string } | { kind: "remote"; id: string };

export const sharingApi = {
  typePrefs: async (person: ShareTypePerson): Promise<ShareTypePrefs> => {
    const { data } = await api.get<Envelope<ShareTypePrefs>>(
      `/sharing/type-prefs/${person.kind}/${enc(person.id)}`
    );
    return data.data;
  },

  setTypePrefs: async (
    person: ShareTypePerson,
    patch: Partial<ShareTypePrefs>
  ): Promise<ShareTypePrefs> => {
    const { data } = await api.put<Envelope<ShareTypePrefs>>(
      `/sharing/type-prefs/${person.kind}/${enc(person.id)}`,
      patch
    );
    return data.data;
  },

  listConsents: async (): Promise<ShareConsentList> => {
    const { data } = await api.get<Envelope<ShareConsentList>>("/sharing/consents");
    return data.data;
  },

  requestConsent: async (username: string): Promise<ShareConsent> => {
    const { data } = await api.post<Envelope<ShareConsent>>("/sharing/consents", { username });
    return data.data;
  },

  answerConsent: async (
    id: string,
    action: "accept" | "decline" | "withdraw"
  ): Promise<ShareConsent> => {
    const { data } = await api.post<Envelope<ShareConsent>>(
      `/sharing/consents/${enc(id)}/${action}`
    );
    return data.data;
  },

  listCompanions: async (): Promise<LinkableCompanionList> => {
    const { data } = await api.get<Envelope<LinkableCompanionList>>("/sharing/companions");
    return data.data;
  },

  linkCompanion: async (companionId: string, userId: string): Promise<LinkableCompanion> => {
    const { data } = await api.put<Envelope<LinkableCompanion>>(
      `/sharing/companions/${enc(companionId)}/link`,
      { userId }
    );
    return data.data;
  },

  unlinkCompanion: async (companionId: string): Promise<LinkableCompanion> => {
    const { data } = await api.delete<Envelope<LinkableCompanion>>(
      `/sharing/companions/${enc(companionId)}/link`
    );
    return data.data;
  },

  /** One person, one companion: the reader's companion IS this person on another server. */
  linkRemoteCompanion: async (companionId: string, remoteId: string): Promise<void> => {
    await api.put(`/sharing/companions/${enc(companionId)}/remote-link`, { remoteId });
  },

  /** "Not the same person": remembered, the question is not asked again. */
  markNotSameRemote: async (companionId: string, remoteId: string): Promise<void> => {
    await api.post(`/sharing/companions/${enc(companionId)}/not-same`, { remoteId });
  },

  /** The same for a member of this server: remembered, the question is not asked again. */
  markNotSameLocal: async (companionId: string, userId: string): Promise<void> => {
    await api.post(`/sharing/companions/${enc(companionId)}/not-same`, { userId });
  },

  /** Trips shared with the reader not looked at yet (dashboard banner, nav dot). */
  receivedTrips: async (): Promise<ReceivedTrips> => {
    const { data } = await api.get<Envelope<ReceivedTrips>>("/sharing/received-trips");
    return data.data;
  },

  markReceivedTripsSeen: async (): Promise<void> => {
    await api.post("/sharing/received-trips/seen");
  },

  tripSharing: async (tripId: string): Promise<TripSharing> => {
    const { data } = await api.get<Envelope<TripSharing>>(`/sharing/trips/${enc(tripId)}`);
    return data.data;
  },

  shareTrip: async (tripId: string, companionId: string): Promise<ShareResult> => {
    const { data } = await api.post<Envelope<ShareResult>>(`/sharing/trips/${enc(tripId)}/share`, {
      companionId,
    });
    return data.data;
  },

  leaveGroup: async (tripId: string): Promise<void> => {
    await api.post(`/sharing/trips/${enc(tripId)}/leave`);
  },

  /** "Fehlende Einträge nachholen": send again what one side of the linked trip lacks. */
  resyncTrip: async (tripId: string): Promise<ResyncResult> => {
    const { data } = await api.post<Envelope<ResyncResult>>(`/sharing/trips/${enc(tripId)}/resync`);
    return data.data;
  },

  listNotices: async (): Promise<ShareNotice[]> => {
    const { data } = await api.get<Envelope<{ notices: ShareNotice[] }>>("/sharing/notices");
    return data.data.notices;
  },

  markNoticeRead: async (id: string): Promise<void> => {
    await api.post(`/sharing/notices/${enc(id)}/read`);
  },

  /** Restore what another member's change replaced, on the reader's own copy. */
  undoNotice: async (id: string): Promise<void> => {
    await api.post(`/sharing/notices/${enc(id)}/undo`);
  },

  /** Answer a conflict with another server: take their value, or keep one's own (F-S4d). */
  /** `alreadySettled`: the copy held the other value by now, so the notice only closed. */
  resolveConflict: async (
    id: string,
    choice: "mine" | "theirs"
  ): Promise<{ alreadySettled?: boolean }> => {
    // The sharing router speaks the `{success, data}` envelope (ADR 0001).
    const res = await api.post<{ data?: { alreadySettled?: boolean } }>(
      `/sharing/notices/${enc(id)}/resolve`,
      { choice }
    );
    return res.data?.data ?? {};
  },

  /**
   * After another member deleted an entry: delete the reader's own copy too. `kept` when the row
   * was the reader's own entry (joined or moved in): it is unlinked and returned, never deleted.
   */
  deleteOwnCopy: async (id: string): Promise<{ kept: boolean }> => {
    const { data } = await api.post<Envelope<{ deleted: boolean; kept?: boolean }>>(
      `/sharing/notices/${enc(id)}/delete-copy`
    );
    return { kept: data.data.kept === true };
  },

  /** "Possibly a duplicate": link the copy with the reader's own entry, or keep both. */
  resolveDuplicate: async (id: string, choice: "link" | "keep"): Promise<void> => {
    await api.post(`/sharing/notices/${enc(id)}/duplicate`, { choice });
  },

  /** "Merge all identical": every open twin notice whose two entries are the same. */
  linkIdenticalTwins: async (): Promise<{
    linked: number;
    waitingForPeer: number;
    skipped: number;
  }> => {
    const { data } = await api.post<
      Envelope<{ linked: number; waitingForPeer: number; skipped: number }>
    >("/sharing/notices/twins/link-identical");
    return data.data;
  },

  /** Changes of linked trips held for confirmation: one item per trip and sender. */
  listPending: async (): Promise<PendingItem[]> => {
    const { data } = await api.get<Envelope<{ items: PendingItem[] }>>("/sharing/pending");
    return data.data.items;
  },

  /**
   * Decide an item's changes: `changeIds` names them; without, "apply" takes all but downgrades
   * and deletes, "reject" refuses all.
   */
  decidePending: async (
    itemId: string,
    how: "apply" | "reject",
    changeIds?: string[],
    onlyMoot?: boolean
  ): Promise<PendingDecision> => {
    const { data } = await api.post<Envelope<PendingDecision>>(
      `/sharing/pending/${enc(itemId)}/${how === "apply" ? "apply-all" : "reject-all"}`,
      { ...(changeIds ? { changeIds } : {}), ...(onlyMoot ? { onlyMoot } : {}) }
    );
    return data.data;
  },

  getChangesMode: async (): Promise<{ mode: ShareChangesMode; explicit: boolean }> => {
    const { data } = await api.get<Envelope<{ mode: ShareChangesMode; explicit: boolean }>>(
      "/sharing/pending/settings"
    );
    return data.data;
  },

  setChangesMode: async (mode: ShareChangesMode): Promise<void> => {
    await api.put("/sharing/pending/settings", { mode });
  },

  /** Business visits held back from linked trips: one entry per trip. */
  listBusinessHolds: async (): Promise<BusinessHoldTrip[]> => {
    const { data } =
      await api.get<Envelope<{ trips: BusinessHoldTrip[] }>>("/sharing/business-holds");
    return data.data.trips;
  },

  /** "Freigeben" (`release`) or "Privat lassen" (`keep-private`) for these holds. */
  decideBusinessHolds: async (
    holdIds: string[],
    how: "release" | "keep-private"
  ): Promise<number> => {
    const { data } = await api.post<Envelope<{ released?: number; kept?: number }>>(
      `/sharing/business-holds/${how}`,
      { holdIds }
    );
    return data.data.released ?? data.data.kept ?? 0;
  },

  setBusinessMode: async (tripId: string, mode: BusinessMode): Promise<void> => {
    await api.put(`/sharing/trips/${enc(tripId)}/business-mode`, { mode });
  },

  inboxCount: async (): Promise<number> => {
    const { data } = await api.get<Envelope<{ count: number }>>("/sharing/inbox/count");
    return data.data.count;
  },
};
