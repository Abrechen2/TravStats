/**
 * Wire schemas of the external-services routes (forgejo#392): request bodies
 * (strict — a typo must not look like a save) and the response shapes the
 * OpenAPI entries document.
 */
import { z } from "./zod";

const fieldValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const adminServiceUpdateSchema = z.strictObject({
  enabled: z.boolean().optional(),
  allowAccountKeys: z.boolean().optional(),
  fields: z.record(z.string(), fieldValue).optional(),
  /** Required to switch on a cloud AI provider (400 CONSENT_REQUIRED without it). */
  confirmDataSharing: z.boolean().optional(),
});

export const connectionAllowedSchema = z.strictObject({ allowed: z.boolean() });

export const accountServiceUpdateSchema = z.strictObject({
  fields: z.record(z.string(), fieldValue).optional(),
  accountDisabled: z.boolean().optional(),
});

export const aiConsentParamsSchema = z.strictObject({
  provider: z.enum(["ollama", "openai", "anthropic", "google", "custom"]),
});
export const aiConsentBodySchema = z.strictObject({
  consent: z.boolean(),
  /** The host the account was shown; a grant for an address that has since changed is refused. */
  destination: z.string().optional(),
});

const lastTest = z
  .object({ at: z.string(), ok: z.boolean(), reason: z.string().nullable() })
  .nullable();

const quota = z
  .object({
    kind: z.enum(["budget", "monthly", "daily", "rateLimit", "none"]),
    used: z.number().optional(),
    limit: z.number().optional(),
    unit: z.string().optional(),
    resetsAt: z.string().optional(),
  })
  .nullable();

const fieldView = z.object({
  key: z.string(),
  kind: z.enum(["secret", "text", "url", "number", "select", "switch"]),
  value: fieldValue,
  masked: z.boolean().optional().describe("Secret fields: `•••• last4`; echo it back to keep"),
  expert: z.boolean(),
  options: z.array(z.string()).optional().describe("`select` fields: the allowed values"),
});

export const adminServiceViewSchema = z.object({
  id: z.string(),
  category: z.string(),
  level: z.enum(["instance", "instanceAndAccount", "account"]),
  credential: z.enum(["key", "oauthClient", "urlKey", "url", "none", "smtp"]),
  keyless: z.boolean(),
  getKeyUrl: z.string().nullable(),
  recommended: z.enum(["free", "freeCredit"]).nullable(),
  enabled: z.boolean(),
  configured: z.boolean(),
  instanceSource: z.enum(["instance", "none"]),
  effectiveSource: z.enum(["account", "instance", "none", "off"]),
  allowAccountKeys: z.boolean().nullable(),
  lastTest,
  quota,
  fields: z.array(fieldView),
  consent: z
    .object({ allowedByAdmin: z.boolean(), accountsConsented: z.number().int() })
    .optional(),
});

export const adminExternalServicesResponseSchema = z.object({
  categories: z.array(z.object({ id: z.string(), services: z.array(adminServiceViewSchema) })),
  accountConnections: z.array(
    z.object({
      id: z.enum(["dawarich", "immich", "strava", "webdav"]),
      allowed: z.boolean(),
      connectedAccounts: z.number().int(),
    })
  ),
});

export const accountServiceViewSchema = z.object({
  id: z.string(),
  getKeyUrl: z.string().nullable(),
  recommended: z.enum(["free", "freeCredit"]).nullable(),
  effectiveSource: z.enum(["account", "instance", "none", "off"]),
  accountDisabled: z.boolean(),
  configured: z.boolean(),
  lastTest,
  quota,
  fields: z.array(fieldView),
});

export const accountExternalServicesResponseSchema = z.object({
  connections: z.array(accountServiceViewSchema),
  ownKeys: z.array(accountServiceViewSchema),
  aiConsents: z.array(
    z.object({
      id: z.string(),
      provider: z.string(),
      destination: z.string(),
      consentedAt: z.string().nullable(),
    })
  ),
  instanceProvided: z.array(
    z.object({
      id: z.string(),
      enabled: z.boolean(),
      recommended: z.enum(["free", "freeCredit"]).nullable(),
    })
  ),
  blocked: z
    .array(
      z.object({
        id: z.string(),
        reason: z.enum(["disabled", "keysForbidden", "connectionForbidden"]),
      })
    )
    .describe(
      "Services this account cannot use its own credential for, and why: the admin switched the " +
        "service off, or forbade own keys or own connections. Those services are left out of " +
        "`connections` and `ownKeys`, so without this list the page could not tell them from " +
        "a service the server simply does not offer."
    ),
  routing: z
    .object({
      mode: z.enum(["auto", "explicit", "off"]),
      selected: z.enum(["openrouteservice", "graphhopper", "custom"]).nullable(),
      providerId: z.enum(["openrouteservice", "graphhopper", "custom"]).nullable(),
      keySource: z.enum(["account", "instance", "selfHosted"]).nullable(),
      hint: z.enum(["noProvider", "selectedUnavailable", "off"]).nullable(),
    })
    .describe(
      "Which routing provider answers THIS account's requests and whose credential it uses. " +
        "`mode: auto` is an unset instance provider (ORS, GraphHopper, then the self-hosted server). " +
        "Computed by the same resolution the routing handlers run."
    ),
});

export const serviceTestResponseSchema = z.object({
  ok: z.boolean(),
  reason: z.string().nullable(),
  usedQuota: z.boolean().describe("Whether the test spent provider quota"),
  source: z
    .enum(["account", "instance", "none"])
    .describe("Whose credential the test used (none: nothing was called)"),
  lastTest,
});

export const aiConsentResponseSchema = z.object({
  provider: z.string(),
  consentedAt: z.string().nullable(),
});

/**
 * The answer of the "Daten an einen Dienst senden?" dialog, sent with the
 * request it confirms (owner, 2026-11-25). `target` is the `provider@host` the
 * dialog showed; a target that changed since is asked again.
 */
export const useConfirmationSchema = z.strictObject({
  mode: z.enum(["once", "always"]),
  target: z.string().min(1).max(300),
});

/** What an outbound use would send, answered with 409 CONFIRMATION_REQUIRED before anything goes. */
export const disclosureSchema = z.object({
  serviceId: z.enum(["aiSuggestionHelp", "mapMatching", "publicRouting", "calendarGeocoder"]),
  host: z.string(),
  provider: z.string(),
  location: z.enum(["cloud", "lan"]),
  fields: z.array(z.string()),
  pointCount: z.number().int(),
  privacyZonesApplied: z.boolean().nullable(),
});

export const useConsentListResponseSchema = z.object({
  consents: z.array(z.object({ serviceId: z.string(), at: z.string(), target: z.string() })),
});

export const featureNoticeIdSchema = z.enum(["mail", "calendar", "plugin", "photos", "location"]);

export const featureNoticeParamsSchema = z.object({ id: featureNoticeIdSchema });

/** The one-time notices this account acknowledged, keyed by feature. */
export const acknowledgedNoticesResponseSchema = z.object({
  acknowledgedNotices: z.record(z.string(), z.object({ at: z.string() })),
});
