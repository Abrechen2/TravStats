import { prisma } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import type { Purpose } from "../../shared/purpose";
import { parsePurposeKey } from "../../shared/purposeCatalogue";

/**
 * A purpose an account's CONFIGURATION names — a calendar rule, a suggestion plugin's answers
 * (2026-12-04, sources spec G1) — as the kind every evidence rule reads plus the catalogue key
 * beside it. The kind stays the counting axis: the business gate, the evidence for business
 * trips and the private/business statistics read `purpose`; a custom purpose contributes its
 * declared base group there and its own key everywhere a detail is shown or written.
 *
 * - null/undefined: no purpose;
 * - `private` | `business`: the kind alone (every rule before 2026-12-04);
 * - `builtin:<key>`: that catalogue entry and its kind;
 * - `custom:<uuid>`: one of the ACCOUNT's own purposes (archived ones included, so a list that
 *   is saved whole keeps the rules it already had); anyone else's is refused, never stored.
 */
export interface AccountPurpose {
  purpose: Purpose | null;
  purposeKey: string | null;
}

export async function resolveAccountPurpose(
  userId: string,
  value: string | null | undefined
): Promise<AccountPurpose> {
  if (value === null || value === undefined) return { purpose: null, purposeKey: null };
  const parsed = parsePurposeKey(value);
  if (!parsed) throw unknown();
  if (parsed.type === "legacy") return { purpose: parsed.kind, purposeKey: null };
  if (parsed.type === "builtin") return { purpose: parsed.kind, purposeKey: parsed.key };
  const own = await prisma.customPurpose.findFirst({
    where: { id: parsed.id, userId },
    select: { kind: true },
  });
  if (!own || (own.kind !== "private" && own.kind !== "business")) throw unknown();
  return { purpose: own.kind, purposeKey: parsed.key };
}

/**
 * Both halves of a write (`purpose` = a kind, `purposeKey` = a catalogue key) as one stored pair.
 * A key decides; a kind beside it must agree with the key's kind. Undefined both: no change.
 */
export async function resolvePurposePair(
  userId: string,
  kind: Purpose | null | undefined,
  key: string | null | undefined
): Promise<AccountPurpose | undefined> {
  if (key === undefined && kind === undefined) return undefined;
  if (key === undefined || key === null) {
    return { purpose: kind ?? null, purposeKey: null };
  }
  const resolved = await resolveAccountPurpose(userId, key);
  if (kind !== undefined && kind !== resolved.purpose) throw unknown();
  return resolved;
}

const unknown = () => new AppError("Unknown purpose", 400, "PURPOSE_UNKNOWN", "purposeKey");
