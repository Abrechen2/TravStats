/**
 * A stored key or password was entered for one server. When a save points the
 * connection at another address and does not carry the secret again, the next
 * request would hand the stored secret to that new address — so such a save is
 * refused and the user types the secret again.
 */
import { AppError } from "../../middleware/errorHandler";
import type { FieldDef } from "./types";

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
      f.kind === "url" &&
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
