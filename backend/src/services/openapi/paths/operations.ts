/**
 * Backups, pending updates, import batches and the remaining flight and
 * airport calls.
 *
 * What these have in common is that none of them is CRUD over a record the
 * user typed. They are operations on the logbook as a whole, and each one has
 * a rule that only shows up when it goes wrong — which is what the
 * descriptions here are for.
 */

import { z } from "zod";

import { registry } from "../registry";
import {
  daysUntilField,
  etaAtAirportField,
  flightPhaseField,
  flightProgressField,
  todayField,
} from "../entryDayFields";
import { changePasswordSchema } from "../../../schemas/auth";
import { flightTimesSchema } from "../../../schemas/times";
import { errorContent } from "./shared";

const badInput = { description: "Invalid input", content: errorContent };
const notFound = { description: "Not found", content: errorContent };
const unauthorized = { description: "Not authenticated", content: errorContent };
const deleted = { description: "Deleted" };
const uuid = z.string().uuid();

// ----------------------------------------------------------------- backup

const backupTag = ["Backup"];

registry.registerPath({
  method: "get",
  path: "/backup",
  summary: "List backups",
  tags: backupTag,
  responses: { 200: { description: "Backups" } },
});

registry.registerPath({
  method: "get",
  path: "/backup/status",
  summary: "Whether a backup is running, and when the last one finished",
  tags: backupTag,
  responses: { 200: { description: "Status" } },
});

registry.registerPath({
  method: "get",
  path: "/backup/{id}",
  summary: "One backup's details",
  tags: backupTag,
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Backup" }, 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/backup",
  summary: "Take a backup now",
  description:
    "Covers the database AND every upload directory. Which directories those are " +
    "is one list in the code with a test that the backup actually uses it — a " +
    "backup that carried the rows but not the files looked complete and was not.",
  tags: backupTag,
  responses: {
    202: {
      description:
        "Started as a background job; poll GET /jobs/{id}. The job result carries the " +
        "`backupId`, a failure its error code.",
      content: {
        "application/json": {
          schema: z.object({
            success: z.boolean(),
            data: z.object({ jobId: z.string().uuid(), backupId: z.string() }),
          }),
        },
      },
    },
    409: { description: "Already running", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/backup/{id}/download",
  summary: "Download a backup archive",
  tags: backupTag,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: {
      description: "Archive",
      content: { "application/octet-stream": { schema: z.string() } },
    },
    404: notFound,
  },
});

registry.registerPath({
  method: "post",
  path: "/backup/{id}/restore",
  summary: "Restore from a backup",
  description:
    "REPLACES everything. This is the one call in the API that can lose data the " +
    "backup does not contain, so a client should confirm in words rather than " +
    "with a button that looks like the others. " +
    "Runs as a background job (202, poll GET /jobs/{id}): reading, checking and " +
    "replaying the archive take minutes. The archive is checked before anything is " +
    "written: a missing or unreadable part fails the job with RESTORE_ARCHIVE_INCOMPLETE " +
    "or RESTORE_ARCHIVE_UNREADABLE (status 400) and nothing restored. An encrypted archive " +
    "(every backup written by this version, AES-256-GCM under a key derived from the instance key) that fails " +
    "authentication fails it with RESTORE_ARCHIVE_DECRYPT_FAILED (400); one written under another " +
    "instance key needs `recoveryKey` and otherwise fails with RESTORE_ARCHIVE_KEY_REQUIRED (409). " +
    "An unencrypted archive whose row this instance wrote encrypted is refused " +
    "(RESTORE_ARCHIVE_DECRYPT_FAILED); one imported from the WebDAV share fails with " +
    "RESTORE_ARCHIVE_UNENCRYPTED (409) until the caller repeats the request with " +
    "acceptUnencryptedArchive. For an older, unencrypted archive " +
    "whose encrypted values were written with another instance's key, the job fails with " +
    "RESTORE_ENCRYPTION_KEY_MISMATCH (409) until the caller repeats the request with " +
    "acceptEncryptionKeyChange, or with `recoveryKey` — the recovery key of the instance that " +
    "wrote the archive, which is checked against the archive's fingerprint (RESTORE_RECOVERY_KEY_WRONG, " +
    "400, nothing restored) and installed as this instance's key before the dump replays, so the " +
    "restored credentials stay readable. A malformed key answers RESTORE_RECOVERY_KEY_INVALID (400) " +
    "synchronously; an instance whose key the ENCRYPTION_KEY variable pins fails the job with " +
    "RESTORE_RECOVERY_KEY_ENV_PINNED (409), and while an earlier key swap that died half-way is " +
    "unresolved with RESTORE_KEY_SWAP_UNRESOLVED (409). An archive written by a newer version fails it with " +
    "RESTORE_ARCHIVE_NEWER (409), one without a usable migration history with " +
    "RESTORE_ARCHIVE_UNVERSIONED or RESTORE_ARCHIVE_FAILED_MIGRATION (400). An archive " +
    "from an older version is replayed and migrated to this version in one transaction; " +
    "a migration that fails on its data fails the job with RESTORE_MIGRATION_FAILED (422) " +
    "and changes nothing. An unknown id, an unfinished backup or a missing file " +
    "still answer synchronously.",
  tags: backupTag,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    202: {
      description: "Restore started as a background job",
      content: {
        "application/json": {
          schema: z.object({ success: z.boolean(), data: z.object({ jobId: z.string().uuid() }) }),
        },
      },
    },
    400: {
      description: "Backup is not completed",
      content: errorContent,
    },
    404: notFound,
    409: {
      description: "Another backup or restore is running",
      content: errorContent,
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/backup/{id}",
  summary: "Delete a backup",
  tags: backupTag,
  request: { params: z.object({ id: z.string() }) },
  responses: { 204: deleted, 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/backup/cleanup",
  summary: "Delete backups past the retention setting",
  tags: backupTag,
  responses: { 200: { description: "Cleaned up" } },
});

registry.registerPath({
  method: "post",
  path: "/backup/{id}/sync",
  summary: "Copy one backup to the configured cloud target",
  tags: backupTag,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    202: {
      description:
        "Upload started; poll GET /jobs/{jobId}. Job kind backup.cloudSync fails with a WEBDAV_BACKUP_* code (AUTH, QUOTA, TIMEOUT, UNREACHABLE, SHARE_ERROR).",
      content: {
        "application/json": {
          schema: z.object({ success: z.boolean(), data: z.object({ jobId: z.string().uuid() }) }),
        },
      },
    },
    400: { description: "Backup is not completed", content: errorContent },
    404: notFound,
    409: {
      description:
        "WebDAV sync is not enabled or configured (WEBDAV_NOT_ENABLED / WEBDAV_NOT_CONFIGURED), or an upload or download is already running (WEBDAV_BACKUP_BUSY)",
      content: errorContent,
    },
    502: { description: "The WebDAV share did not answer as expected", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/backup/cloud/list",
  summary: "List backups on the cloud target",
  tags: backupTag,
  responses: {
    200: { description: "Remote backups" },
    409: { description: "WebDAV sync is not enabled", content: errorContent },
    502: { description: "The WebDAV share did not answer as expected", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/backup/cloud/download",
  summary: "Fetch a backup back from the cloud target",
  tags: backupTag,
  responses: {
    202: {
      description:
        "Download started; poll GET /jobs/{jobId}. Job kind backup.cloudDownload succeeds with {backupId, verified}: the backup is then in the backup list. verified=false means the archive predates checksums and was accepted on its size alone. Fails with WEBDAV_DOWNLOAD_TRUNCATED, WEBDAV_DOWNLOAD_CHECKSUM_MISMATCH (nothing is kept) or a WEBDAV_BACKUP_* code.",
      content: {
        "application/json": {
          schema: z.object({ success: z.boolean(), data: z.object({ jobId: z.string().uuid() }) }),
        },
      },
    },
    400: badInput,
    404: { description: "No such backup on the share", content: errorContent },
    409: {
      description:
        "WebDAV not enabled or configured, the name is already in the backup list (WEBDAV_BACKUP_EXISTS), or a transfer is already running (WEBDAV_BACKUP_BUSY)",
      content: errorContent,
    },
    502: { description: "The WebDAV share did not answer as expected", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/backup/cloud/test",
  summary: "Try the cloud target",
  description: "Writes and removes a probe file — the only honest test of a write target.",
  tags: backupTag,
  responses: { 200: { description: "Reachable and writable" }, 400: badInput },
});

// --------------------------------------------------------- pending updates

const pendingTag = ["Pending updates"];

registry.registerPath({
  method: "get",
  path: "/pending-updates",
  summary: "Changes proposed by live flight data, awaiting a decision",
  description:
    "Automatic lookups do not overwrite a flight. They propose, and the proposal " +
    "waits here until it is applied or rejected — which is what keeps a wrong " +
    "match from silently rewriting a flight that was recorded correctly.",
  tags: pendingTag,
  request: {
    query: z.object({
      status: z
        .string()
        .optional()
        .describe("pending, applied, rejected, expired, edited or superseded"),
      flightId: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: "Pending updates",
      content: {
        "application/json": {
          schema: z.object({
            updates: z.array(
              z.object({
                id: z.string(),
                flightId: z.string(),
                status: z.string(),
                apiSource: z.string(),
                fetchedAt: z.string(),
                expiresAt: z.string(),
                createdAt: z.string(),
                changes: z.unknown(),
              })
            ),
            count: z.number().int(),
          }),
        },
      },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/pending-updates/statistics",
  summary: "How many proposals are waiting, applied and rejected",
  tags: pendingTag,
  responses: { 200: { description: "Statistics" } },
});

registry.registerPath({
  method: "get",
  path: "/pending-updates/{id}",
  summary: "One proposal",
  tags: pendingTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 200: { description: "Proposal" }, 404: notFound },
});

registry.registerPath({
  method: "put",
  path: "/pending-updates/{id}",
  summary: "Edit a proposal before applying it",
  description:
    "`editedData` takes the proposal snapshot's fields, each nullable. It is laid over the proposal and any earlier edit: a field left out keeps the proposal's value, unknown fields are refused. Times may omit seconds.",
  tags: pendingTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 200: { description: "Updated" }, 400: badInput, 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/pending-updates/{id}/preview",
  summary: "What applying this proposal would change",
  description: "Field by field, before anything is written.",
  tags: pendingTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 200: { description: "Diff" }, 404: notFound },
});

// Bulk counterparts (Forgejo #33). Both answer with a per-id outcome list, not
// a single flag: partial success is the normal case, and collapsing it would
// hide proposals the caller believes were accepted.
registry.registerPath({
  method: "post",
  path: "/pending-updates/apply",
  summary: "Apply several proposals at once",
  tags: pendingTag,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ ids: z.array(z.string()).min(1).max(200) }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Per-id outcome",
      content: {
        "application/json": {
          schema: z.object({
            requested: z.number(),
            applied: z.number(),
            failed: z.number(),
            results: z.array(
              z.object({
                id: z.string(),
                status: z.enum(["applied", "rejected", "failed"]),
                error: z.string().optional(),
              })
            ),
          }),
        },
      },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/pending-updates/reject",
  summary: "Reject several proposals at once",
  tags: pendingTag,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ ids: z.array(z.string()).min(1).max(200) }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Per-id outcome",
      content: {
        "application/json": {
          schema: z.object({
            requested: z.number(),
            rejected: z.number(),
            failed: z.number(),
            results: z.array(
              z.object({
                id: z.string(),
                status: z.enum(["applied", "rejected", "failed"]),
                error: z.string().optional(),
              })
            ),
          }),
        },
      },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/pending-updates/{id}/apply",
  summary: "Apply a proposal to its flight",
  tags: pendingTag,
  request: { params: z.object({ id: uuid }) },
  responses: {
    200: { description: "Applied" },
    404: notFound,
    410: { description: "Expired", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/pending-updates/{id}/reject",
  summary: "Reject a proposal",
  tags: pendingTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 200: { description: "Rejected" }, 404: notFound },
});

registry.registerPath({
  method: "delete",
  path: "/pending-updates/{id}",
  summary: "Delete a proposal",
  tags: pendingTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 204: deleted, 404: notFound },
});

// -------------------------------------------------------- import batches

const importTag = ["Import"];

registry.registerPath({
  method: "get",
  path: "/import-batches",
  summary: "Every import that has run",
  description:
    "The log an import writes so it can be undone. A batch groups whatever one " +
    "file created, across domains.",
  tags: importTag,
  responses: { 200: { description: "Batches" } },
});

registry.registerPath({
  method: "post",
  path: "/import-batches",
  summary: "Start a batch",
  tags: importTag,
  responses: { 201: { description: "Created" }, 400: badInput },
});

registry.registerPath({
  method: "get",
  path: "/import-batches/{id}/items",
  summary: "What one import created",
  description:
    "Rows from every domain the batch touched. Flights and cruises are keyed by " +
    "`importBatchId`, lodging by `batchId` — both are queried, which is the sort " +
    "of difference a consumer should not have to discover.",
  tags: importTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 200: { description: "Items" }, 404: notFound },
});

registry.registerPath({
  method: "delete",
  path: "/import-batches/{id}",
  summary: "Undo an import",
  description: "Deletes what the batch created, and nothing that existed before it.",
  tags: importTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 204: deleted, 404: notFound },
});

// -------------------------------------------------------------- flights

const flightsTag = ["Flights"];

const airportEnd = z.object({ city: z.string().nullable(), country: z.string().nullable() });

/** Exported so the route's test holds the payload to it (forgejo#132, 2026-09-27). */
export const nextFlightResponse = z.object({
  today: todayField,
  flight: z
    .object({
      id: uuid,
      airline: z.string().nullable(),
      airlineIata: z.string().nullable(),
      flightNumber: z.string().nullable(),
      depIata: z.string().nullable(),
      arrIata: z.string().nullable(),
      departureTime: z
        .string()
        .datetime()
        .nullable()
        .describe("Legacy mirror of `times.departure`; read `times` instead."),
      arrivalTime: z.string().datetime().nullable(),
      depTimeSemantics: z.string(),
      arrTimeSemantics: z.string(),
      depTimezone: z
        .string()
        .nullable()
        .describe("The zone the departure was stored with, else today's catalogue zone."),
      arrTimezone: z.string().nullable(),
      times: flightTimesSchema,
      phase: flightPhaseField,
      progress: flightProgressField,
      etaAtAirport: etaAtAirportField,
      daysUntil: daysUntilField,
      tripId: uuid.nullable(),
      departure: airportEnd,
      arrival: airportEnd,
    })
    .nullable()
    .describe("Null when nothing is ahead."),
});

registry.registerPath({
  method: "get",
  path: "/flights/next",
  summary: "The next flight that has not departed",
  description:
    "Carries `times` and both zones: a reminder scheduled from the bare " +
    "`departureTime` of a flight written before zones were stored would be off " +
    "by the airport's offset.",
  tags: flightsTag,
  responses: {
    200: {
      description: "Next flight, or nothing",
      content: { "application/json": { schema: nextFlightResponse } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/flights/geo",
  summary: "Flights as geometry for the map",
  description:
    "Paginated. Route lines come from `geometry.coordinates`, not from the " +
    "airports' own coordinates — those are not populated on this payload.",
  tags: flightsTag,
  request: {
    query: z.object({
      page: z.coerce.number().int().optional(),
      limit: z.coerce.number().int().optional(),
    }),
  },
  responses: { 200: { description: "GeoJSON features" } },
});

registry.registerPath({
  method: "get",
  path: "/flights/enrichment-candidates",
  summary: "Flights that could still gain data from a lookup",
  tags: flightsTag,
  responses: { 200: { description: "Candidates" } },
});

registry.registerPath({
  method: "post",
  path: "/flights/{id}/enrich-historical",
  summary: "Fill in one historical flight from a provider",
  tags: flightsTag,
  request: { params: z.object({ id: uuid }) },
  responses: {
    200: { description: "Enriched" },
    404: notFound,
    503: { description: "No provider configured", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/flights/refresh-historical-bulk/preview",
  summary: "What a bulk refresh would touch, and what it would cost",
  description:
    "Provider calls are metered, so the count matters before the run rather than " + "after it.",
  tags: flightsTag,
  responses: { 200: { description: "Preview" } },
});

registry.registerPath({
  method: "post",
  path: "/flights/refresh-historical-bulk",
  summary: "Refresh many historical flights",
  tags: flightsTag,
  responses: {
    202: { description: "Started" },
    503: { description: "No provider configured", content: errorContent },
  },
});

// ------------------------------------------------------------- airports

const airportsTag = ["Airports"];

registry.registerPath({
  method: "get",
  path: "/airports/{code}",
  summary: "One airport by IATA or ICAO",
  description:
    "IATA codes are not unique across closed and active airports, so a closed " +
    "predecessor and its successor can share one. The catalogue keys on the code " +
    "AND whether it is closed.",
  tags: airportsTag,
  request: { params: z.object({ code: z.string() }) },
  // Authenticated since 2026-09-19, unlike `/airports/search`: a miss here
  // fetches from a provider and INSERTS into the global catalogue.
  responses: { 200: { description: "Airport" }, 401: unauthorized, 404: notFound },
});

registry.registerPath({
  method: "get",
  path: "/airports/coords/nearest",
  summary: "The nearest airport to a position",
  tags: airportsTag,
  request: { query: z.object({ lat: z.coerce.number(), lon: z.coerce.number() }) },
  responses: { 200: { description: "Nearest airport" }, 400: badInput },
});

registry.registerPath({
  method: "post",
  path: "/airports",
  summary: "Add an airport the catalogue does not have",
  description:
    "User-added rows survive a catalogue re-seed: re-seeding skips a code it " +
    "already holds and never overwrites what a user entered.",
  tags: airportsTag,
  responses: { 201: { description: "Created" }, 400: badInput },
});

registry.registerPath({
  method: "post",
  path: "/airports/enrich",
  summary: "Fill in missing airport details from a provider",
  tags: airportsTag,
  responses: {
    200: { description: "Enriched" },
    503: { description: "No provider configured", content: errorContent },
  },
});

// ----------------------------------------------------------------- auth

const authTag = ["Auth"];

registry.registerPath({
  method: "post",
  path: "/auth/login",
  summary: "Sign in",
  description:
    "The session is an HttpOnly cookie, not a bearer token in the body — a token " +
    "a script can read is a token a script can steal.\n\n" +
    "A correct password does not always mean a session. With two-factor enabled " +
    "the answer is `{requiresTwoFactor: true}` plus a short-lived cookie for the " +
    "second step, and that branch is checked BEFORE the must-change-password one: " +
    "an account carrying both flags would otherwise get a password-change token " +
    "on the password alone, which is a full takeover.",
  tags: authTag,
  responses: {
    200: { description: "Signed in, or a second factor is required" },
    401: { description: "Wrong credentials", content: errorContent },
    429: { description: "Too many attempts", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/auth/logout",
  summary: "Sign out",
  tags: authTag,
  responses: { 200: { description: "Signed out" } },
});

registry.registerPath({
  method: "post",
  path: "/auth/register",
  summary: "Create an account",
  description: "Refused when the instance has registration switched off.",
  tags: authTag,
  responses: {
    201: { description: "Created" },
    400: badInput,
    403: { description: "Registration is closed", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/auth/me",
  summary: "Who the caller is",
  description:
    "`tokenScope` is the scope (`read`, `write` or `admin`) of the personal access token the " +
    "call was made with, and `null` for a browser session.",
  tags: authTag,
  responses: {
    200: {
      description: "The current user",
      content: {
        "application/json": {
          schema: z.object({
            user: z.object({
              id: z.string(),
              username: z.string(),
              isAdmin: z.boolean(),
              firstName: z.string().nullable(),
              lastName: z.string().nullable(),
              isSharedDemo: z.boolean(),
              providerQuotaRefused: z.boolean(),
            }),
            tokenScope: z.enum(["read", "write", "admin"]).nullable(),
          }),
        },
      },
    },
    401: { description: "Not signed in", content: errorContent },
  },
});

registry.registerPath({
  method: "delete",
  path: "/auth/me",
  summary: "Delete the caller's own account, at once",
  description:
    "Removes the account with every row and file. Needs the password, the second factor " +
    "where the account has one (or, instead of both, a passkey assertion from " +
    "POST /auth/passkeys/reauth/options in `passkeyResponse`: 403 DELETE_PASSKEY_INVALID), " +
    "where the account has one, and `confirmation`: the account's username typed out (the " +
    "legacy words DELETE / LÖSCHEN stay accepted; anything else is 400 " +
    "DELETE_CONFIRMATION_INVALID). Connections with people on other servers are withdrawn " +
    "first, so those servers are told. Refused for the " +
    "shared demo (403 DEMO_ACCOUNT_FORBIDDEN) and the last admin (409 DELETE_LAST_ADMIN). " +
    "A wrong password is 403 DELETE_PASSWORD_INCORRECT (not 401: the client signs out on 401); a missing or wrong code is 403 " +
    "DELETE_SECOND_FACTOR_REQUIRED / DELETE_SECOND_FACTOR_INVALID.",
  tags: authTag,
  responses: {
    200: {
      description: "Deleted; the session cookie is cleared",
      content: { "application/json": { schema: z.object({ deleted: z.literal(true) }) } },
    },
    400: badInput,
    403: {
      description: "Wrong password or second factor, or the shared demo account",
      content: errorContent,
    },
    409: { description: "The last remaining admin", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/auth/change-password",
  summary: "Change the password",
  description:
    "Revokes every API token and closes every other session. Called with a cookie, the caller " +
    "gets a fresh cookie; called with an API token (the Companion), that one token stays valid " +
    "and every other token of the account is revoked.",
  tags: authTag,
  request: {
    body: { content: { "application/json": { schema: changePasswordSchema } }, required: true },
  },
  responses: {
    200: { description: "Changed" },
    400: badInput,
    401: { description: "Wrong current password", content: errorContent },
  },
});
