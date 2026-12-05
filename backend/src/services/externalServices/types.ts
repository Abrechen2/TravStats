/**
 * Types of the external-services catalogue (forgejo#392,
 * docs/superpowers/specs/2026-10-30-external-services.md).
 */
import type { LlmProviderKind } from "../llm/llmEndpoint";

export const CATEGORY_ORDER = [
  "flight",
  "mapsRoutes",
  "photosLocation",
  "personal",
  "ai",
  "openData",
  "syncMail",
  "instance",
] as const;
export type CategoryId = (typeof CATEGORY_ORDER)[number];

export type ServiceLevel = "instance" | "instanceAndAccount" | "account";
export type CredentialKind = "key" | "oauthClient" | "urlKey" | "url" | "none" | "smtp";
export type Recommended = "free" | "freeCredit" | null;
export type FieldKind = "secret" | "text" | "url" | "number" | "select" | "switch";

/** Where a field is stored. `admin`/`user` are columns of the settings rows. */
export type FieldStore = "admin" | "user" | "smtp";

export interface FieldDef {
  key: string;
  kind: FieldKind;
  expert: boolean;
  store: FieldStore;
  /** Column (admin/user) or SmtpConfig property. */
  column: string;
  options?: readonly string[];
}

/** How a service's `enabled` is stored — the existing switch wherever one exists. */
export type EnabledBinding =
  | { kind: "policy" }
  /** Existing boolean admin columns; enabled = any of them on, writing sets all. */
  | { kind: "adminColumns"; columns: readonly string[] }
  | { kind: "smtp" }
  | { kind: "federation" }
  | { kind: "push" }
  | { kind: "usageStats" };

export type TesterId =
  | "airlabs"
  | "aviationstack"
  | "aerodatabox"
  | "aeroapi"
  | "adsbx"
  | "adsblol"
  | "airplaneslive"
  | "opensky"
  | "openrouteservice"
  | "graphhopper"
  | "googlePlaces"
  | "logostream"
  | "immich"
  | "photoprism"
  | "dawarich"
  | "webdav"
  | "ollama"
  | "llmCloud";

export interface ServiceDef {
  id: string;
  category: CategoryId;
  level: ServiceLevel;
  credential: CredentialKind;
  recommended: Recommended;
  /** Works without any credential. */
  keyless: boolean;
  /**
   * No off switch: the service is core to the app and cannot be honoured as
   * "off" without breaking it (forgejo#392, invariant 2). The page shows it as
   * always on and says why; the write route refuses to switch it off.
   */
  alwaysOn: boolean;
  /** Where to get a key; null when there is nothing to get. */
  getKeyUrl: string | null;
  /** `apiKeyResolver` provider id, when the resolver serves this service. */
  resolverProvider?: string;
  enabled: EnabledBinding;
  fields: readonly FieldDef[];
  /** Account-side fields (UserSettings columns) — only for instanceAndAccount / connections. */
  accountFields: readonly FieldDef[];
  /** Field keys that must all hold a value for the instance side to count as configured. */
  requiredFields: readonly string[];
  /** Cloud AI provider: the LLM slot kind. Remote Ollama and custom count as cloud. */
  ai?: { kind: LlmProviderKind };
  tester?: TesterId;
  /** apiQuota provider id for observed/hinted quota. */
  quotaProvider?:
    "aerodatabox" | "airlabs" | "aviationstack" | "opensky" | "adsbx" | "adsblol" | "airplaneslive";
  /** Account connection (Dawarich, Immich, Strava, WebDAV) rather than an own-key. */
  connection?: boolean;
  /**
   * False: no row in the admin list. Dawarich is something accounts connect
   * themselves; the admin sees it only under "what accounts may connect".
   */
  adminRow?: boolean;
}

/** Persisted admin policy; every list holds catalogue service ids. */
export interface ExternalServicePolicy {
  disabled: string[];
  accountKeysForbidden: string[];
  connectionsForbidden: string[];
}

/** Persisted per-account preferences. */
export interface ExternalServicePrefs {
  disabled: string[];
  /** Per provider: when consent was given and the endpoint it was given for. */
  aiConsent: Record<string, { at: string; destination: string }>;
  /**
   * "Immer erlauben für diesen Dienst" (owner, 2026-11-25): per service, when it
   * was given and the target (`provider@host`) it was given for. A changed
   * target asks again (`useConsent.ts`).
   */
  useConsent: Record<string, { at: string; destination: string }>;
  /**
   * One-time "what this feature reads, stores and sends" notices the account
   * acknowledged (`featureNotices.ts`). A UX step, never a gate: the server-side
   * gates do not read it.
   */
  acknowledgedNotices: Record<string, { at: string }>;
}

export interface LastTest {
  at: string;
  ok: boolean;
  reason: string | null;
}
