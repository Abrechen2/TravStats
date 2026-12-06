/**
 * The remaining surface: parsing, imports, Immich albums, chains and
 * memberships, uploads, and the odds and ends.
 *
 * Most of these turn something a user HAS — an email, a spreadsheet, a photo
 * library — into records. The shared rule across all of them is that nothing is
 * written by the call that reads: a parse or a preview returns a proposal, and
 * a second call commits it. That is what makes an import reviewable instead of
 * a leap.
 */

import { z } from "zod";

import { registry } from "../registry";
import { errorContent, photoConversionUnavailable, photoUnreadable, timeRefused } from "./shared";
import { captureFieldsSchema } from "../../photos/captureFields";
import { PARSER_SUPPORTED_DOMAINS } from "../../../shared/domains";
import { WORKSHOP_DOMAINS } from "../../../shared/annotationLabels";
import { parseRetentionFields } from "../../../schemas/document";
import { diagnosticBundleSchema } from "../../diagnostics/bundleSchema";
import { v2StatusSchema } from "../../parsers/templates/v2/status";

const badInput = { description: "Invalid input", content: errorContent };
const notFound = { description: "Not found", content: errorContent };
const deleted = { description: "Deleted" };
const uuid = z.string().uuid();

/**
 * Which domains a document can be read as.
 *
 * Taken from the same constant the routes validate against, so the docs cannot
 * claim a domain the server rejects — or, as happened, stay silent about one it
 * accepts. Naming the values is the whole point: "a `domain` field" does not
 * tell a reader that hotel confirmations are supported.
 *
 * WHAT IS DELIBERATELY ABSENT, because the question comes up:
 *
 * PLACES cannot be parsed. A booking confirmation describes a night, a flight
 * or a sailing; it rarely describes somewhere you want to go. Places arrive
 * through the map search, a Google Maps saved-list import, or the spreadsheet.
 *
 * TRIPS are not a parse target at all. A trip is the container, not the
 * content. One is made by hand, created alongside an import, or proposed from
 * flights that have none by POST /trips/detect.
 */
const parseDomain = z
  .enum(PARSER_SUPPORTED_DOMAINS)
  .default("flight")
  .describe("What to read the document as. Omitted means flight.");

const parseBody = {
  content: {
    "multipart/form-data": {
      schema: z.object({
        email: z.string().describe("The document itself"),
        domain: parseDomain,
        retain: z
          .enum(["true", "false"])
          .optional()
          .describe("Keep the file as a document (.eml and .txt; a .msg is refused with 415)"),
      }),
    },
  },
  required: true,
};

// ------------------------------------------------------------- parsing

const MISMATCH_NOTE =
  " Detection runs whatever the domain asked for: a rail, cruise or lodging request " +
  "for a document that clearly is another kind of booking answers with an empty result " +
  "and `domainMismatch: { detected, confidence }` (rail adds `fallbackCode: otherDomain`), " +
  "so the client can send the user to the right import instead of showing a misreading. " +
  "A flight request is never overruled.";

const parseTag = ["Parsing"];

registry.registerPath({
  method: "post",
  path: "/parse-email-file",
  summary: "Read a booking out of an email",
  description:
    "multipart/form-data with the .eml, plus a `domain` saying what to read it " +
    "as — flight, cruise, lodging or rail. All four are supported; omitting the field " +
    "means flight. Returns candidates for review; nothing is stored. A document " +
    "it cannot read comes back as an empty result with a reason, not as an error " +
    "— 'no booking here' is an answer, not a failure. With `retain=true` the file is " +
    "kept as a document and the answer carries its `documentId`." +
    MISMATCH_NOTE,
  tags: parseTag,
  request: { body: parseBody },
  responses: { 200: { description: "Parse result" }, 400: badInput },
});

registry.registerPath({
  method: "post",
  path: "/parse-pdf",
  summary: "Read a booking out of a PDF",
  description:
    "Same four domains as the email route — flight, cruise, lodging or rail — and the " +
    "same contract: a proposal, never a write. JSON body with the PDF as base64. " +
    "Send `retain: true` to keep the input as a document (the answer then carries `documentId`), " +
    "or `documentId` instead of the content to read a document already kept — the path for an " +
    "original too large to send as base64 in a JSON body (forgejo#116). " +
    "A PDF with no text layer answers 422 and belongs on /parse-image." +
    MISMATCH_NOTE,
  tags: parseTag,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            pdfBase64: z
              .string()
              .optional()
              .describe("The PDF, base64. Required unless documentId is sent"),
            domain: parseDomain,
            ...parseRetentionFields,
          }),
        },
      },
      required: true,
    },
  },
  responses: {
    200: { description: "Parse result" },
    400: badInput,
    404: { description: "documentId names no document of yours", content: errorContent },
    413: { description: "Too large to keep", content: errorContent },
    415: { description: "The kept document is not a PDF", content: errorContent },
    422: { description: "No text layer", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/parse-boardingpass/availability",
  summary: "Whether boarding-pass scanning can run here",
  tags: parseTag,
  responses: { 200: { description: "Availability" } },
});

registry.registerPath({
  method: "get",
  path: "/parse-boardingpass/providers",
  summary: "Which scanning providers are configured",
  tags: parseTag,
  responses: { 200: { description: "Providers" } },
});

registry.registerPath({
  method: "get",
  path: "/parse-boardingpass/check",
  summary: "Check one provider",
  tags: parseTag,
  responses: { 200: { description: "Result" } },
});

registry.registerPath({
  method: "post",
  path: "/boardingpass/propose",
  summary: "Propose a flight from a scanned boarding pass",
  description:
    "Duplicate detection compares against a window around the departure, in the " +
    "airport's own zone — comparing UTC instants declared the same flight twice " +
    "as two, either side of midnight.",
  tags: parseTag,
  responses: { 200: { description: "Proposal" }, 400: badInput },
});

registry.registerPath({
  method: "get",
  path: "/flight-lookup/{flightNumber}",
  summary: "Look a flight up with a data provider",
  description:
    "The number is sent unpadded whatever the user typed: providers key on 'EK51' " +
    "and answer a padded 'EK051' with nothing at all. The stored spelling is kept " +
    "and the answer mapped back onto it. Each airport of a hit carries `timezone` and " +
    "`scheduledLocal` (its own wall clock) beside the UTC `scheduledTime`. When no " +
    "flight came back because a provider failed, the answer is " +
    "`error: LOOKUP_PROVIDER_FAILED` with `providerFailures` " +
    "(auth | quota | timeout | plan_restricted | provider_error | blocked per provider) — never " +
    "a plain 'not found'. `tz` is the asker's IANA zone and decides what 'today' is.",
  tags: parseTag,
  request: {
    params: z.object({ flightNumber: z.string() }),
    query: z.object({ date: z.string().optional(), tz: z.string().optional() }),
  },
  responses: {
    200: { description: "Lookup result" },
    404: notFound,
    503: { description: "No provider configured", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/flight-lookup/bulk",
  summary: "Look up several flights",
  description:
    "Up to 10 per call. Send `flightNumbers` (+ one shared `date`) or `items` " +
    "(`{flightNumber, date?}` each, for rows on different days). Every result carries its " +
    "`index`, and a failed row names its reason: `LOOKUP_PROVIDER_FAILED` with " +
    "`providerFailures`, or `INVALID_DATE`.",
  tags: parseTag,
  responses: {
    200: { description: "Results" },
    503: { description: "No provider configured", content: errorContent },
  },
});

// -------------------------------------------------------------- import

const importTag = ["Import"];

registry.registerPath({
  method: "post",
  path: "/import/parse",
  summary: "Read a spreadsheet without writing anything",
  description:
    "Pure read, nothing is stored. `source: fr24` and `generic_csv` take a CSV; " +
    "`source: tracker` takes another flight tracker's export as `content` (OpenFlights " +
    "CSV, AirTrail JSON, Jetlog CSV, Flighty CSV, an App in the Air text export or an FR24 " +
    "CSV) and recognises the format from the file unless `format` names it. The answer " +
    "then carries `format`; a file nothing recognises answers `format: null`, a " +
    "`parserErrors` entry with code `unknownFormat`, and `expected`: what each format is " +
    "recognised by.",
  tags: importTag,
  responses: { 200: { description: "Parsed" }, 400: badInput },
});

registry.registerPath({
  method: "post",
  path: "/import/preview",
  summary: "What an import would change, per sheet",
  description:
    "Always available before a write. The replace-contents mode is the only one " +
    "that can lose data: it takes a full backup first, states how many entries " +
    "would disappear, and refuses to run if the backup fails.",
  tags: importTag,
  responses: { 200: { description: "Preview" }, 400: badInput },
});

registry.registerPath({
  method: "get",
  path: "/lodging-import/batches",
  summary: "Lodging imports that have run",
  tags: importTag,
  responses: { 200: { description: "Batches" } },
});

registry.registerPath({
  method: "delete",
  path: "/lodging-import/batches/{id}",
  summary: "Undo a lodging import",
  tags: importTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 204: deleted, 404: notFound },
});

// -------------------------------------------------------------- immich

const immichTag = ["Immich"];

registry.registerPath({
  method: "get",
  path: "/trips/{id}/immich/albums",
  summary: "Albums linked to a trip",
  description:
    "A link is one of two modes. LINK stores no bytes: images stream through an " +
    "ownership-checked proxy. IMPORT copies the originals in as ordinary trip " +
    "photos, idempotent per asset. `?provider=photoprism` lists the albums of the " +
    "connected PhotoPrism (default `immich`); a link row carries its `provider`, and " +
    "the album id is only unique within one source. Failures answer 502 with the " +
    "fixed kinds `unreachable|auth|notFound|protocol|invalidUrl`, a missing " +
    "connection 409 `notConfigured`.",
  tags: immichTag,
  request: {
    params: z.object({ id: uuid }),
    query: z.object({ provider: z.enum(["immich", "photoprism"]).optional() }),
  },
  responses: {
    200: { description: "Linked albums" },
    404: notFound,
    409: { description: "No connection for that source", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/trips/{id}/immich/albums",
  summary: "Link an album to a trip",
  description:
    "Each album names its `provider` (`immich` default, or `photoprism`); one request " +
    "links into one source. PhotoPrism links are LINK mode only until the import " +
    "phase: `mode: import` answers 400 `importNotSupported`.",
  tags: immichTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 201: { description: "Linked" }, 400: badInput, 404: notFound },
});

registry.registerPath({
  method: "delete",
  path: "/trips/{id}/immich/albums/{linkId}",
  summary: "Unlink an album",
  tags: immichTag,
  request: { params: z.object({ id: uuid, linkId: uuid }) },
  responses: { 204: deleted, 404: notFound },
});

registry.registerPath({
  method: "get",
  path: "/trips/{id}/immich/albums/{linkId}/assets",
  summary: "What is in a linked album",
  tags: immichTag,
  request: { params: z.object({ id: uuid, linkId: uuid }) },
  responses: { 200: { description: "Assets" }, 404: notFound },
});

registry.registerPath({
  method: "get",
  path: "/trips/{id}/immich/albums/{linkId}/assets/{assetId}/file",
  summary: "Stream one asset through the proxy",
  description:
    "Ownership- and membership-checked, with browser ETag caching and its own " +
    "`Cache-Control: private` over the API-wide `no-store`. The asset id is an Immich " +
    "UUID or, for a PhotoPrism link, the hex hash of the file. Only `image/*` and " +
    "`video/*` bodies are forwarded; an upstream failure paints a no-store placeholder.",
  tags: immichTag,
  request: { params: z.object({ id: uuid, linkId: uuid, assetId: z.string() }) },
  responses: {
    200: { description: "Image bytes", content: { "image/*": { schema: z.string() } } },
    404: notFound,
  },
});

registry.registerPath({
  method: "get",
  path: "/photo-journeys/{id}/preview/{index}/file",
  summary: "Stream one photograph of a suggested journey's preview strip",
  description:
    "The row is the grant: the caller owns the journey, and the asset id comes from " +
    "the stored `previewAssetIds` at the given INDEX — never from the request. That is " +
    "what keeps owning one journey from becoming a reader for the whole library, which " +
    "the album route buys with a membership check it has no album for. Same private " +
    "immutable caching and the same 1x1 placeholder on an upstream failure.",
  tags: immichTag,
  request: {
    params: z.object({ id: uuid, index: z.coerce.number().int().min(0).max(63) }),
    query: z.object({ size: z.enum(["thumbnail", "preview", "original"]).optional() }),
  },
  responses: {
    200: { description: "Image bytes", content: { "image/*": { schema: z.string() } } },
    404: notFound,
    409: { description: "No Immich connection configured", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/trips/{id}/immich/albums/{linkId}/import-job",
  summary: "How an album import is going",
  tags: immichTag,
  request: { params: z.object({ id: uuid, linkId: uuid }) },
  responses: { 200: { description: "Job state" }, 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/trips/{id}/immich/albums/{linkId}/resync",
  summary: "Import the album again",
  description:
    "Refuses while an import is in flight, and checks that BEFORE resetting the " +
    "job — the other order clobbers a running job and then strands it, because a " +
    "fresh import will not start against a link that is already busy.",
  tags: immichTag,
  request: { params: z.object({ id: uuid, linkId: uuid }) },
  responses: {
    202: { description: "Resync started" },
    409: { description: "Import already running", content: errorContent },
    404: notFound,
  },
});

registry.registerPath({
  method: "get",
  path: "/trips/{id}/immich/estimate",
  summary: "How much an import would fetch",
  tags: immichTag,
  request: {
    params: z.object({ id: uuid }),
    query: z.object({
      albumId: z.string(),
      provider: z
        .enum(["immich", "photoprism"])
        .optional()
        .describe("Photo source; default immich"),
    }),
  },
  responses: { 200: { description: "Estimate" }, 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/trips/{id}/immich/cover",
  summary: "Use an Immich asset as the trip cover",
  tags: immichTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 200: { description: "Cover set" }, 404: notFound },
});

// -------------------------------------------- chains, memberships, rest

const lodgingTag = ["Lodging"];

registry.registerPath({
  method: "get",
  path: "/lodging-chains",
  summary: "Hotel chains the caller can see: the catalogue plus their own",
  tags: lodgingTag,
  responses: { 200: { description: "Chains" } },
});

registry.registerPath({
  method: "get",
  path: "/lodging-chains/{id}",
  summary: "One chain",
  tags: lodgingTag,
  request: { params: z.object({ id: z.coerce.number().int() }) },
  responses: { 200: { description: "Chain" }, 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/lodging-chains",
  summary: "Add a chain as the caller's own (200 with the existing row when the name is known)",
  tags: lodgingTag,
  responses: { 201: { description: "Created" }, 400: badInput },
});

registry.registerPath({
  method: "get",
  path: "/lodging-memberships",
  summary: "The user's loyalty programmes",
  tags: lodgingTag,
  responses: { 200: { description: "Memberships" } },
});

registry.registerPath({
  method: "post",
  path: "/lodging-memberships",
  summary: "Add a loyalty programme",
  tags: lodgingTag,
  responses: { 201: { description: "Created" }, 400: badInput },
});

registry.registerPath({
  method: "patch",
  path: "/lodging-memberships/{id}",
  summary: "Update a loyalty programme",
  tags: lodgingTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 200: { description: "Updated" }, 400: badInput, 404: notFound },
});

registry.registerPath({
  method: "delete",
  path: "/lodging-memberships/{id}",
  summary: "Remove a loyalty programme",
  tags: lodgingTag,
  request: { params: z.object({ id: uuid }) },
  responses: { 204: deleted, 404: notFound },
});

// ---------------------------------------------------------------- misc

const miscTag = ["Misc"];

registry.registerPath({
  method: "get",
  path: "/airline-logos/{code}",
  summary: "An airline's logo",
  description:
    "Resolved through four sources in order, each falling through on a miss. " +
    "The tile is served as it comes and is meant to be drawn BARE: it carries " +
    "its own background, and painting a plate behind it once shipped an " +
    "invisible logo. Cached on disk and served stale while a refresh runs.",
  tags: miscTag,
  request: {
    params: z.object({ code: z.string() }),
    query: z.object({ variant: z.string().optional() }),
  },
  responses: {
    200: { description: "Image bytes", content: { "image/*": { schema: z.string() } } },
    404: notFound,
  },
});

registry.registerPath({
  method: "post",
  path: "/uploads/receipt",
  summary: "Upload a receipt",
  description:
    "`multipart/form-data` with ONE file in the part `receipt` (JPEG, PNG, WebP or PDF; checked by magic numbers, not by the claimed mimetype). The file is kept as a document of kind `invoice`.",
  tags: miscTag,
  request: {
    body: {
      required: true,
      content: {
        "multipart/form-data": {
          schema: z.object({ receipt: z.string().openapi({ format: "binary" }) }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "Uploaded",
      content: {
        "application/json": {
          schema: z.object({
            success: z.literal(true),
            receiptUrl: z.string(),
            filename: z.string(),
            size: z.number().int(),
            mimetype: z.string(),
          }),
        },
      },
    },
    400: badInput,
  },
});

registry.registerPath({
  method: "get",
  path: "/uploads/receipts/{filename}/content",
  summary: "Fetch a receipt",
  description:
    "A receipt uploaded before receipts became documents (newer ones are " +
    "`/documents/{id}/file`). Answered with `Cache-Control: private, no-store`. " +
    "The former URL `/uploads/receipts/{filename}` — which ends in the file's " +
    "extension, so extension-based proxy caches would store it — answers a 308 " +
    "redirect to this one.",
  tags: miscTag,
  request: { params: z.object({ filename: z.string() }) },
  responses: {
    200: { description: "File", content: { "application/octet-stream": { schema: z.string() } } },
    404: notFound,
  },
});

registry.registerPath({
  method: "delete",
  path: "/uploads/receipts/{filename}",
  summary: "Delete a receipt",
  tags: miscTag,
  request: { params: z.object({ filename: z.string() }) },
  responses: { 204: deleted, 404: notFound },
});

registry.registerPath({
  method: "get",
  path: "/diagnostic-export",
  summary: "A support bundle about this instance",
  description:
    "An allowlist of structured fields for a public bug report: versions, " +
    "platform, per-domain account counts, non-secret settings (booleans, " +
    "numbers, closed enums), row counts, migration status, and recent log " +
    "events reduced to time, level, category, event key, error code/class and " +
    "`file:line` frames. No log text, names, URLs, query strings or values. A " +
    'section that could not be collected is `{status: "failed", errorCode}`. ' +
    "Admins get the server-wide bundle (`scope: server`). Every other account " +
    "gets `scope: user`: only its own row counts, domain switches and log " +
    "lines, without the `runtime`, `settings` and `database` sections.",
  tags: miscTag,
  responses: {
    200: {
      description: "Diagnostic bundle",
      content: { "application/json": { schema: diagnosticBundleSchema } },
    },
    403: { description: "The shared demo account", content: errorContent },
    429: { description: "Rate-limited", content: errorContent },
    500: {
      description: "The bundle failed its own allowlist (`DIAGNOSTIC_EXPORT_REJECTED`)",
      content: errorContent,
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/analytics/events",
  summary: "Report a usage event",
  description: "Only when the instance has usage statistics switched on.",
  tags: miscTag,
  responses: { 204: { description: "Recorded" } },
});

registry.registerPath({
  method: "post",
  path: "/trips/{id}/photos/{photoId}/cover",
  summary: "Use a trip photo as the cover",
  tags: miscTag,
  request: { params: z.object({ id: uuid, photoId: uuid }) },
  responses: { 200: { description: "Cover set" }, 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/places/visits/{visitId}/photos",
  summary: "Attach photos to a visit",
  description:
    "multipart/form-data, up to 20 files in `photos` — JPEG, PNG, WebP, GIF, HEIC or HEIF. " +
    "A HEIC/HEIF original is kept as uploaded (its checksum is of those bytes) and gets a " +
    "JPEG copy for display; `takenAt` is read from each file's EXIF (forgejo#192). The " +
    "optional text field `takenAt` (companion#59) fills it only where the file's EXIF has " +
    "none — EXIF wins — and is accepted with exactly ONE file; `lat`/`lon` are validated " +
    "but a visit photo stores no position. Several files beside any of the three fields, " +
    "or an offset-less `takenAt`, is a 400 and nothing is stored.",
  tags: ["Places"],
  request: {
    params: z.object({ visitId: uuid }),
    body: {
      content: {
        "multipart/form-data": {
          schema: captureFieldsSchema.extend({
            photos: z.array(z.string().openapi({ format: "binary" })),
          }),
        },
      },
    },
  },
  responses: {
    201: { description: "Uploaded" },
    400: badInput,
    404: notFound,
    422: photoUnreadable,
    503: photoConversionUnavailable,
  },
});

registry.registerPath({
  method: "post",
  path: "/place-lists/curated/{key}/subscribe",
  summary: "Subscribe to a shipped checklist",
  tags: ["Places"],
  request: { params: z.object({ key: z.string() }) },
  responses: { 201: { description: "Subscribed" }, 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/place-lists/curated/items/{itemId}/tick",
  summary: "Tick a checklist item",
  tags: ["Places"],
  request: { params: z.object({ itemId: z.string() }) },
  responses: { 422: timeRefused, 200: { description: "Ticked" }, 404: notFound },
});

registry.registerPath({
  method: "get",
  path: "/place-lists/curated/{key}/suggestions",
  summary: "Places from the catalogue this checklist would accept",
  tags: ["Places"],
  request: { params: z.object({ key: z.string() }) },
  responses: { 200: { description: "Suggestions" }, 404: notFound },
});

registry.registerPath({
  method: "get",
  path: "/parser-templates",
  summary: "Parser templates",
  description: "The per-airline rules the built-in parser reads a booking with.",
  tags: parseTag,
  responses: { 200: { description: "Templates" } },
});

registry.registerPath({
  method: "get",
  path: "/parser-templates/{id}",
  summary: "One template",
  tags: parseTag,
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Template" }, 404: notFound },
});

/** One side of a workshop preview: which sample, and what it read from it. */
const previewSide = z.object({
  sampleId: z.string().uuid(),
  filename: z.string().nullable(),
  result: z.object({
    matched: z.boolean(),
    fields: z.array(z.object({ name: z.string(), value: z.string() })),
    confidence: z.number().nullable(),
  }),
});

registry.registerPath({
  method: "post",
  path: "/parser-templates/{id}/preview",
  summary: "Run a derived template before activating it",
  description:
    "Runs the template against the sample it was derived from AND a held-out sample of the same domain, and names the fields it would read. Activation refuses a template whose preview has not run, or whose patterns changed since it did.",
  tags: parseTag,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: {
      description: "What the template would read",
      content: {
        "application/json": {
          schema: z.object({
            templateId: z.string().uuid(),
            domain: z.enum(WORKSHOP_DOMAINS),
            own: previewSide.nullable().describe("The sample the template was derived from"),
            heldOut: previewSide
              .nullable()
              .describe("A second sample of the same domain, never seen by the derivation"),
            heldOutReason: z
              .literal("noSecondSample")
              .nullable()
              .describe("Why there is no held-out side, when there is none"),
            canActivate: z
              .boolean()
              .describe("False until the template reads its own sample; activation refuses"),
            patternsHash: z
              .string()
              .describe(
                "Fingerprint of the extraction rules this proof was made against. Re-deriving the template changes it, and activation is refused again — see PATCH."
              ),
          }),
        },
      },
    },
    404: notFound,
  },
});

registry.registerPath({
  method: "patch",
  path: "/parser-templates/{id}",
  summary: "Update a template",
  description:
    "Activating requires a passing preview from `POST /parser-templates/{id}/preview`; without one the answer is 409 `PREVIEW_REQUIRED`.",
  tags: parseTag,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: { description: "Updated" },
    400: badInput,
    404: notFound,
    409: { description: "Not previewed", content: errorContent },
  },
});

registry.registerPath({
  method: "delete",
  path: "/parser-templates/{id}",
  summary: "Delete a template",
  tags: parseTag,
  request: { params: z.object({ id: z.string() }) },
  responses: { 204: deleted, 404: notFound },
});

// v1 fields describe airline templates only; `v2` lists every v2 template
// with its state, and the reason when it is not active.
const templateStatusContent = {
  "application/json": {
    schema: z.object({
      templates: z.array(
        z.object({
          iata: z.string(),
          airline: z.string(),
          version: z.string(),
          source: z.enum(["builtin", "cached"]),
        })
      ),
      total: z.number().int().describe("Number of v1 airline templates loaded"),
      githubRepo: z.string(),
      v2: v2StatusSchema,
    }),
  },
};

registry.registerPath({
  method: "get",
  path: "/template-status",
  summary: "Which parser templates are current",
  tags: parseTag,
  responses: { 200: { description: "Status", content: templateStatusContent } },
});

registry.registerPath({
  method: "post",
  path: "/template-status/sync",
  summary: "Refresh the airline templates from GitHub (admin only)",
  description:
    "Replaces the instance-wide template registry every user parses with, so it is an operator action: a non-admin account is answered 403.",
  tags: parseTag,
  responses: {
    200: { description: "Synced", content: templateStatusContent },
    403: { description: "The shared demo account", content: errorContent },
  },
});
