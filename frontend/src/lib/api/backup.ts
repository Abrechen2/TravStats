import { api } from "./client";
import { waitForJob } from "./jobs";
import type { BackupEntry } from "./types";

/**
 * The automatic backup has no switch (settings v3 S6): it is always on, so the
 * server's `backupEnabled` (always true, kept for older clients) is not read here.
 */
export interface BackupScheduleSettings {
  backupInterval: "daily" | "weekly" | "monthly";
  backupRetentionDays: number;
  /** rc/beta pre-upgrade dumps kept (0 = all); finals are never pruned. */
  preUpgradeDumpKeep?: number;
  backupCloudRetention?: boolean;
  /** The zone the backup hour is read in; null = the server's own zone (ADR 0002). */
  backupZone?: string | null;
  /** Server-reported: the zone the scheduler actually runs in. */
  backupZoneEffective?: string;
  /** Server-reported: the server's own zone, the default. */
  hostZone?: string;
}

/** What every account may know about the server's own backup (`GET /settings/instance-backup`). */
export interface InstanceBackupStatus {
  /** When the newest completed backup finished; null when there is none. */
  completedAt: string | null;
  running: boolean;
}

export const backupApi = {
  /** Open to every account; the backup list stays admin-only. */
  getInstanceStatus: async (): Promise<InstanceBackupStatus> => {
    const { data } = await api.get<InstanceBackupStatus>("/settings/instance-backup");
    return data;
  },

  getBackupSettings: async (): Promise<BackupScheduleSettings> => {
    const { data } = await api.get<BackupScheduleSettings>("/admin/backup-settings");
    return data;
  },

  updateBackupSettings: async (
    settings: Partial<BackupScheduleSettings>
  ): Promise<BackupScheduleSettings> => {
    const { data } = await api.put<BackupScheduleSettings>("/admin/backup-settings", settings);
    return data;
  },

  list: async (): Promise<{
    backups: BackupEntry[];
  }> => {
    const { data } = await api.get<{
      backups: BackupEntry[];
    }>("/backup");
    return data;
  },

  get: async (
    id: string
  ): Promise<{
    backup: BackupEntry;
  }> => {
    const { data } = await api.get<{
      backup: BackupEntry;
    }>(`/backup/${id}`);
    return data;
  },

  /**
   * Start a backup. Answers at once with a job (the dump and the archive take
   * minutes); `waitForJob` reads the outcome.
   */
  create: async (options?: {
    type?: "full" | "partial";
    retentionDays?: number;
  }): Promise<{ jobId: string; backupId: string }> => {
    const { data } = await api.post<{
      success: boolean;
      data: { jobId: string; backupId: string };
    }>("/backup", options || {});
    return data.data;
  },

  download: async (id: string): Promise<Blob> => {
    const response = await api.get<Blob>(`/backup/${id}/download`, {
      responseType: "blob",
    });
    return response.data;
  },

  restore: async (
    id: string,
    options: {
      scope: "full" | "database" | "files";
      createBackupBefore?: boolean;
      /**
       * Sent only on the second attempt, after the server refused the first
       * with `RESTORE_ENCRYPTION_KEY_MISMATCH` and the admin acknowledged that
       * the stored credentials in the archive will not decrypt here.
       */
      acceptEncryptionKeyChange?: boolean;
      /**
       * The recovery key of the instance that wrote the archive, pasted after
       * `RESTORE_ENCRYPTION_KEY_MISMATCH`. The server checks it against the
       * archive and installs it before the restore, so the credentials stay readable.
       */
      recoveryKey?: string;
      /**
       * Sent only on the second attempt, after `RESTORE_ARCHIVE_UNENCRYPTED`:
       * the admin confirmed this unencrypted archive from the share as a legacy restore.
       */
      acceptUnencryptedArchive?: boolean;
      /** The fresh re-authentication a restore with `recoveryKey` needs. */
      password?: string;
      code?: string;
      recoveryCode?: string;
      /** Or a passkey assertion instead of the password (the reveal step's other way). */
      passkeyResponse?: Record<string, unknown>;
    }
  ): Promise<{ jobId: string }> => {
    // A job, like `create`: the preflight refusals (RESTORE_*) arrive as the
    // job's error code rather than as this response.
    const { data } = await api.post<{ success: boolean; data: { jobId: string } }>(
      `/backup/${id}/restore`,
      options
    );
    return data.data;
  },

  delete: async (
    id: string,
    remote = false
  ): Promise<{
    success: boolean;
    message: string;
  }> => {
    const { data } = await api.delete<{
      success: boolean;
      message: string;
    }>(`/backup/${id}`, { params: { remote: String(remote) } });
    return data;
  },

  getStatus: async (): Promise<{
    running: boolean;
    currentBackup: {
      id: string;
      status: string;
      startedAt: string | null;
    } | null;
  }> => {
    const { data } = await api.get<{
      running: boolean;
      currentBackup: {
        id: string;
        status: string;
        startedAt: string | null;
      } | null;
    }>("/backup/status");
    return data;
  },

  cleanup: async (): Promise<{
    success: boolean;
    deletedCount: number;
    message: string;
  }> => {
    const { data } = await api.post<{
      success: boolean;
      deletedCount: number;
      message: string;
    }>("/backup/cleanup");
    return data;
  },

  /**
   * Upload one backup to the share. The upload outlives the browser's request
   * timeout, so the server answers with a job and this waits for its outcome:
   * a failed upload throws `JobFailedError` carrying the cause's code.
   */
  syncToCloud: async (id: string): Promise<void> => {
    const { data } = await api.post<{ success: boolean; data: { jobId: string } }>(
      `/backup/${id}/sync`
    );
    await waitForJob(data.data.jobId);
  },

  listCloudBackups: async (): Promise<{
    backups: Array<{
      name: string;
      size: number;
      lastModified: string;
    }>;
  }> => {
    const { data } = await api.get<{
      backups: Array<{
        name: string;
        size: number;
        lastModified: string;
      }>;
    }>("/backup/cloud/list");
    return data;
  },

  testCloudConnection: async (): Promise<{
    success: boolean;
    message: string;
  }> => {
    const { data } = await api.post<{
      success: boolean;
      message: string;
    }>("/backup/cloud/test");
    return data;
  },

  /**
   * Fetch a backup from the share into the backup list (a job, like the
   * upload). `onProgress` gets bytes received of bytes expected while it runs.
   * `verified` is false for an archive that predates checksums.
   */
  downloadFromCloud: async (
    backupName: string,
    onProgress?: (done: number, total: number) => void
  ): Promise<{ backupId: string; verified: boolean }> => {
    const { data } = await api.post<{ success: boolean; data: { jobId: string } }>(
      "/backup/cloud/download",
      { backupName }
    );
    return waitForJob<{ backupId: string; verified: boolean }>(data.data.jobId, {
      onPoll: (job) => {
        if (job.progress) onProgress?.(job.progress.done, job.progress.total);
      },
    });
  },
};
