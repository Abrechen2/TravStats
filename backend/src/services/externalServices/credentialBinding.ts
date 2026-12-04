/**
 * A stored key or password was entered for one server. When a save points the
 * connection at another address and does not carry the secret again, the next
 * request would hand the stored secret to that new address — so such a save is
 * refused and the user types the secret again.
 */
import { AppError } from "../../middleware/errorHandler";
import { SERVICES } from "./catalogue";
import type { FieldDef, FieldStore } from "./types";

/**
 * Fields that name the far side of a credential as much as a URL does: the SMTP
 * server's host, port, TLS mode and login, and the WebDAV login. Every `url` field counts
 * too. The account side has none beyond its URLs.
 */
const ENDPOINT_COLUMNS: Readonly<Record<FieldStore, readonly string[]>> = {
  admin: ["webdavUsername"],
  // `secure` too: switching TLS off would send the stored password in the clear.
  smtp: ["host", "port", "secure", "username"],
  user: [],
};

const namesEndpoint = (f: FieldDef): boolean =>
  f.kind === "url" || ENDPOINT_COLUMNS[f.store].includes(f.column);

export function credentialsReentryRequired(): AppError {
  return new AppError(
    "Enter the key or password again: the server address changed",
    400,
    "CREDENTIALS_REENTRY_REQUIRED"
  );
}

/**
 * `writes` are the column values a save is about to store (a secret left out or
 * echoed masked is absent), `stored` the row as it is now.
 */
export function assertSecretsFollowEndpoint(
  defs: readonly FieldDef[],
  writes: Record<string, unknown>,
  stored: Record<string, unknown> | null
): void {
  if (!stored) return;
  const moved = defs.some(
    (f) =>
      namesEndpoint(f) &&
      f.column in writes &&
      writes[f.column] !== null &&
      writes[f.column] !== stored[f.column]
  );
  if (!moved) return;
  const keepsSecret = defs.some(
    (f) => f.kind === "secret" && !!stored[f.column] && !(f.column in writes)
  );
  if (keepsSecret) throw credentialsReentryRequired();
}

/**
 * The same rule for the instance's own keys (the admin's Immich, PhotoPrism,
 * Dawarich, AI providers, WebDAV, SMTP and the rest): judged per catalogue
 * service, so a new address of one service never asks for another service's key.
 * `writes` are column values about to be stored in `store`, `stored` that row now.
 */
export function assertInstanceSecretsFollowEndpoint(
  store: "admin" | "smtp",
  writes: Record<string, unknown>,
  stored: Record<string, unknown> | null
): void {
  for (const service of SERVICES) {
    const defs = service.fields.filter((f) => f.store === store);
    if (defs.some((f) => f.kind === "secret")) assertSecretsFollowEndpoint(defs, writes, stored);
  }
}
