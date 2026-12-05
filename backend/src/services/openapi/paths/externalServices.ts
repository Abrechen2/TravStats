/**
 * External services (forgejo#392): the admin façade and the account view.
 * Spec: docs/superpowers/specs/2026-10-30-external-services.md.
 */
import { z } from "zod";

import { registry } from "../registry";
import {
  accountExternalServicesResponseSchema,
  accountServiceUpdateSchema,
  accountServiceViewSchema,
  adminExternalServicesResponseSchema,
  adminServiceUpdateSchema,
  adminServiceViewSchema,
  aiConsentBodySchema,
  useConsentListResponseSchema,
  acknowledgedNoticesResponseSchema,
  featureNoticeParamsSchema,
  aiConsentParamsSchema,
  aiConsentResponseSchema,
  connectionAllowedSchema,
  serviceTestResponseSchema,
} from "../../../schemas/externalServices";
import { errorContent } from "./shared";

const adminTags = ["Administration"];
const accountTags = ["Settings"];
const id = z.object({ id: z.string().describe("Catalogue service id, e.g. `airlabs`") });
const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });

registry.registerPath({
  method: "get",
  path: "/admin/external-services",
  summary: "Every external service, as the instance sees it",
  description:
    "Catalogue order. Secrets are masked (`•••• last4`). `enabled` and `configured` are " +
    "separate: enabled without a needed credential is 'Schlüssel fehlt'. Nothing calls out.",
  tags: adminTags,
  responses: {
    200: {
      description: "Categories and account connections",
      content: json(adminExternalServicesResponseSchema),
    },
  },
});

registry.registerPath({
  method: "put",
  path: "/admin/external-services/{id}",
  summary: "Change a service",
  description:
    "A façade over the stores the per-service pages write. Secrets: empty string removes, " +
    "the masked echo keeps. Switching on a cloud AI provider needs `confirmDataSharing: true` " +
    "(`CONSENT_REQUIRED`). Admin off blocks the service for every account and the ENV fallback.",
  tags: adminTags,
  request: { params: id, body: { content: json(adminServiceUpdateSchema) } },
  responses: {
    200: { description: "The service as it now reads", content: json(adminServiceViewSchema) },
    400: { description: "VALIDATION_FAILED or CONSENT_REQUIRED", content: errorContent },
    404: { description: "SERVICE_NOT_FOUND", content: errorContent },
  },
});

registry.registerPath({
  method: "put",
  path: "/admin/external-services/connections/{id}",
  summary: "Allow or forbid accounts to connect a service",
  description: "`id` is dawarich, immich, strava or webdav.",
  tags: adminTags,
  request: { params: id, body: { content: json(connectionAllowedSchema) } },
  responses: {
    200: {
      description: "Saved",
      content: json(z.object({ id: z.string(), allowed: z.boolean() })),
    },
    404: { description: "SERVICE_NOT_FOUND", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/admin/external-services/{id}/test",
  summary: "Test a service's instance credential",
  description:
    "Runs the existing tester and persists `lastTest` (reason is a stable code). A switched-off " +
    "service answers 409 `SERVICE_DISABLED` without calling out. `usedQuota` says whether a metered request was spent. " +
    "An empty instance credential answers `no_instance_key` without calling out; `?effective=1` tests the key this admin's " +
    "requests really use and `source` names whose it was.",
  tags: adminTags,
  request: { params: id, query: z.object({ effective: z.enum(["0", "1", "true"]).optional() }) },
  responses: {
    200: { description: "The verdict", content: json(serviceTestResponseSchema) },
    404: { description: "SERVICE_NOT_FOUND", content: errorContent },
    409: { description: "SERVICE_DISABLED", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/settings/external-services",
  summary: "What this account may connect, bring and consent to",
  description:
    "Connections the admin allows, own-key services, cloud-AI consents for admin-allowed " +
    "providers, and what the instance provides. `effectiveSource` says which credential serves a request.",
  tags: accountTags,
  responses: {
    200: { description: "The account view", content: json(accountExternalServicesResponseSchema) },
  },
});

registry.registerPath({
  method: "put",
  path: "/settings/external-services/{id}",
  summary: "Save the account's own key or connection, or switch the service off for it",
  description:
    'Saving fields tests them and persists `lastTest`; `fields.<key> = ""` removes a credential ' +
    "(the instance's applies again). `accountDisabled: true` stops every call for this account.",
  tags: accountTags,
  request: { params: id, body: { content: json(accountServiceUpdateSchema) } },
  responses: {
    200: { description: "The service as it now reads", content: json(accountServiceViewSchema) },
    400: { description: "VALIDATION_FAILED", content: errorContent },
    403: {
      description: "ACCOUNT_KEYS_NOT_ALLOWED or CONNECTION_NOT_ALLOWED",
      content: errorContent,
    },
    404: { description: "SERVICE_NOT_FOUND", content: errorContent },
    409: { description: "SERVICE_DISABLED", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/settings/external-services/{id}/test",
  summary: "Test the account's own key or connection",
  description:
    "Runs the tester against the credential THIS account stored (never the instance's) and persists " +
    "`lastTest`. A service switched off for the account or by the admin answers 409 `SERVICE_DISABLED` " +
    "without calling out; a service without account fields is 404 `SERVICE_NOT_FOUND`.",
  tags: accountTags,
  request: { params: id },
  responses: {
    200: { description: "The verdict", content: json(serviceTestResponseSchema) },
    404: { description: "SERVICE_NOT_FOUND", content: errorContent },
    409: { description: "SERVICE_DISABLED", content: errorContent },
  },
});

registry.registerPath({
  method: "put",
  path: "/settings/external-services/ai-consent/{provider}",
  summary: "Grant or withdraw this account's consent to a cloud AI provider",
  description:
    "Per provider (ollama = remote only, openai, anthropic, google, custom). Documents of this " +
    "account go to a provider only after this consent; the admin must have allowed it first (409 otherwise).",
  tags: accountTags,
  request: { params: aiConsentParamsSchema, body: { content: json(aiConsentBodySchema) } },
  responses: {
    200: { description: "The stored consent", content: json(aiConsentResponseSchema) },
    409: { description: "SERVICE_DISABLED", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/settings/external-services/use-consents",
  summary: "Services this account allowed for good ('Immer erlauben')",
  description:
    "One row per service with the target (`provider@host`) the permission was given for. A changed target asks again.",
  tags: accountTags,
  responses: {
    200: { description: "The standing permissions", content: json(useConsentListResponseSchema) },
  },
});

registry.registerPath({
  method: "get",
  path: "/settings/external-services/notices",
  summary: "The one-time feature notices this account acknowledged",
  description:
    "Keyed by feature (mail, calendar, plugin, photos, location). A UX record only: no server-side gate reads it.",
  tags: accountTags,
  responses: {
    200: {
      description: "The acknowledged notices",
      content: json(acknowledgedNoticesResponseSchema),
    },
  },
});

registry.registerPath({
  method: "put",
  path: "/settings/external-services/notices/{id}",
  summary: "Acknowledge a feature notice (idempotent)",
  tags: accountTags,
  request: { params: featureNoticeParamsSchema },
  responses: {
    200: {
      description: "All acknowledged notices",
      content: json(acknowledgedNoticesResponseSchema),
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/settings/external-services/use-consents/{id}",
  summary: "Revoke a standing permission; the next use asks again",
  tags: accountTags,
  request: {
    params: z.object({
      id: z.enum(["aiSuggestionHelp", "mapMatching", "publicRouting", "calendarGeocoder"]),
    }),
  },
  responses: {
    204: { description: "Revoked (also when none was stored)" },
    404: { description: "Unknown service", content: errorContent },
  },
});
