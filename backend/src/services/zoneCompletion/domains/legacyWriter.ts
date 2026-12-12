import type { DbTransaction } from "../../../db";
import type { Columns } from "../types";
import { LEGACY, LEGACY_TOUCHED } from "./legacyFlights";

/**
 * The write and the undo of one legacy-flight pick. The caller holds the row lock and has proven
 * the row's hash (rowStep), so the guard here is only that an end still carries the tag (apply);
 * the undo restores every column the review may touch from the before-image.
 */

const INSTANTS = new Set(["departureTime", "arrivalTime"]);

const toData = (values: Columns, keys: readonly string[]) =>
  Object.fromEntries(
    keys
      .filter((k) => k in values)
      .map((k) => {
        const v = values[k];
        return [k, INSTANTS.has(k) ? (typeof v === "string" ? new Date(v) : null) : v];
      })
  );

export async function applyLegacy(
  tx: DbTransaction,
  rowId: string,
  values: Columns
): Promise<number> {
  // share-exempt: the account's own pick per flight; each copy's owner reviews their own row
  const r = await tx.flight.updateMany({
    where: { id: rowId, OR: [{ depTimeSemantics: LEGACY }, { arrTimeSemantics: LEGACY }] },
    data: toData(values, LEGACY_TOUCHED),
  });
  return r.count;
}

export async function restoreLegacy(
  tx: DbTransaction,
  rowId: string,
  before: Columns
): Promise<number> {
  // share-exempt: zone completion undo, the account's own rows only
  const r = await tx.flight.updateMany({
    where: { id: rowId },
    data: toData(before, LEGACY_TOUCHED),
  });
  return r.count;
}
