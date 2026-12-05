import { api } from "./client";

/**
 * One-time "what is read, stored and sent" notices for the data features. A UX
 * record only: no server-side gate reads it (backend `featureNotices.ts`).
 */
export const FEATURE_NOTICE_IDS = ["mail", "calendar", "plugin", "photos", "location"] as const;
export type FeatureNoticeId = (typeof FEATURE_NOTICE_IDS)[number];

export type AcknowledgedNotices = Partial<Record<FeatureNoticeId, { at: string }>>;

export const featureNoticesApi = {
  async list(): Promise<AcknowledgedNotices> {
    const { data } = await api.get<{ acknowledgedNotices: AcknowledgedNotices }>(
      "/settings/external-services/notices"
    );
    return data.acknowledgedNotices;
  },
  async acknowledge(id: FeatureNoticeId): Promise<AcknowledgedNotices> {
    const { data } = await api.put<{ acknowledgedNotices: AcknowledgedNotices }>(
      `/settings/external-services/notices/${id}`
    );
    return data.acknowledgedNotices;
  },
};
