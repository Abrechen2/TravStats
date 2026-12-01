/**
 * The user's actions on a mail import result, each idempotent by result and each with an undo
 * (spec 2026-11-30-mail-import-results, "Actions"). Repeating the action a result is resolved
 * with answers the same again and writes nothing; another action on a resolved result is 409.
 */
import { randomUUID } from "crypto";

import { prisma } from "../../../db";
import { Prisma, type MailImportResult } from "../../../prisma";
import { AppError } from "../../../middleware/errorHandler";
import { updateFlightHandler } from "../../../routes/flights/update";
import { updateStaySchema } from "../../../schemas/lodging";
import { addLinks, unlinkFromEntry } from "../../documents/documentEntryLinks";
import type { EntryType } from "../../documents/documentFormats";
import { updateStayRecord } from "../../lodging/stayWrites";
import { dismissMessage } from "../inbox";
import type { DismissReason } from "../classify/rules";
import { extractFacts } from "./extract";
import { entryFacts, findExisting, KIND_ENTRY_TYPE } from "./match";
import {
  AlreadyRecorded,
  createFromPayload,
  resolveTrip,
  undoCreate,
  type Created,
} from "./create";
import { isLinked } from "./evaluate";
import { buildChange, currentValues, same } from "./change";
import { callHandler } from "./internalCall";
import { hasEntryWrites, updateEntry } from "./entryWrites";
import {
  allowedActionsOf,
  type ChangeView,
  type EntryRefView,
  type ResultAction,
  type ResultState,
} from "./view";

type Json = Prisma.InputJsonValue;
const json = (value: unknown): Json => value as unknown as Json;

export type MutatingAction = Exclude<ResultAction, "retry">;

export interface ActionBody {
  tripId?: string;
  newTrip?: { name: string };
  entryId?: string;
  entryType?: string;
  reason?: DismissReason;
}

export interface ActionAnswer {
  row: MailImportResult;
  entry: EntryRefView | null;
  undoToken: string | null;
}

type UndoData =
  | {
      kind: "unlink";
      entry: EntryRefView;
      previousState: ResultState;
      previousEntry?: unknown;
      /** False when the link existed before the action: undo then leaves it. Absent = linked. */
      linked?: boolean;
    }
  | { kind: "create"; created: Created["undo"]; previousState: ResultState }
  | {
      kind: "restore";
      target: EntryRefView;
      fields: ChangeView["fields"];
      linked: boolean;
      previousState: ResultState;
    }
  | { kind: "dismiss"; previousState: ResultState };

export async function ownResult(userId: string, id: string): Promise<MailImportResult> {
  const row = await prisma.mailImportResult.findFirst({ where: { id, userId } });
  if (!row) throw new AppError("No such result", 404, "MAIL_RESULT_NOT_FOUND");
  return row;
}

async function payloadOf(row: MailImportResult): Promise<unknown> {
  if (!row.documentId) return null;
  const document = await prisma.document.findFirst({
    where: { id: row.documentId, userId: row.userId },
    select: { parsedPayload: true },
  });
  return document?.parsedPayload ?? null;
}

/** Files the kept original with an entry; already filed there is fine. Returns whether it linked. */
async function file(userId: string, row: MailImportResult, entry: EntryRefView): Promise<boolean> {
  if (!row.documentId) return false;
  if (await isLinked(row.documentId, entry)) return false;
  try {
    await addLinks(userId, row.documentId, [
      { entry: { type: entry.type as EntryType, id: entry.id } },
    ]);
    return true;
  } catch (error) {
    if (error instanceof AppError && error.code === "DOCUMENT_LINK_EXISTS") return false;
    if (error instanceof AppError && error.code === "DOCUMENT_NOT_FOUND") {
      throw new AppError("The kept original is gone", 409, "MAIL_DOCUMENT_GONE");
    }
    throw error;
  }
}

async function resolve(
  row: MailImportResult,
  action: MutatingAction,
  state: ResultState,
  entry: EntryRefView | null,
  undo: UndoData,
  extra: Partial<Prisma.MailImportResultUpdateInput> = {}
): Promise<ActionAnswer> {
  const undoToken = randomUUID();
  const updated = await prisma.mailImportResult.update({
    where: { id: row.id },
    data: {
      state,
      resolution: action,
      resolvedAt: new Date(),
      resolvedEntry: entry ? json(entry) : Prisma.JsonNull,
      auto: false,
      undoToken,
      undoData: json(undo),
      ...extra,
    },
  });
  return { row: updated, entry, undoToken };
}

async function alreadyRecorded(row: MailImportResult, entry: EntryRefView): Promise<never> {
  const linked = row.documentId ? await isLinked(row.documentId, entry) : false;
  await prisma.mailImportResult.update({
    where: { id: row.id },
    data: { state: linked ? "recorded" : "documentMissing", existingEntry: json(entry) },
  });
  throw new AlreadyRecordedAnswer(entry);
}

/** 409 `ALREADY_RECORDED` naming the entry; the route answers it (an object is no AppError extra). */
export class AlreadyRecordedAnswer extends Error {
  constructor(readonly entry: EntryRefView) {
    super("This booking is already recorded");
  }
}

/**
 * One action at a time per account (the process is one Node process, like the job registry):
 * two taps on the same result can never both write before either records its resolution.
 */
const queues = new Map<string, Promise<unknown>>();
function serialized<T>(userId: string, work: () => Promise<T>): Promise<T> {
  const before = queues.get(userId) ?? Promise.resolve();
  const next = before.catch(() => undefined).then(work);
  queues.set(userId, next);
  void next
    .finally(() => {
      if (queues.get(userId) === next) queues.delete(userId);
    })
    .catch(() => undefined);
  return next;
}

export function performAction(
  userId: string,
  resultId: string,
  action: MutatingAction,
  body: ActionBody
): Promise<ActionAnswer> {
  return serialized(userId, () => performActionNow(userId, resultId, action, body));
}

export function undoAction(userId: string, undoToken: string): Promise<MailImportResult> {
  return serialized(userId, () => undoActionNow(userId, undoToken));
}

async function performActionNow(
  userId: string,
  resultId: string,
  action: MutatingAction,
  body: ActionBody
): Promise<ActionAnswer> {
  const row = await ownResult(userId, resultId);
  if (row.resolution) {
    if (row.resolution === action) {
      return {
        row,
        entry: (row.resolvedEntry as EntryRefView | null) ?? null,
        undoToken: row.undoToken,
      };
    }
    throw new AppError("This result is already resolved", 409, "MAIL_RESULT_RESOLVED");
  }
  if (!allowedActionsOf(row).includes(action)) {
    throw new AppError(
      "This action is not offered for the result",
      409,
      "MAIL_RESULT_ACTION_NOT_ALLOWED"
    );
  }
  const previousState = row.state as ResultState;
  const change = row.change as ChangeView | null;
  switch (action) {
    case "attach": {
      const entry = (row.existingEntry as EntryRefView | null) ?? change?.target ?? null;
      if (!entry)
        throw new AppError("No entry to attach to", 409, "MAIL_RESULT_ACTION_NOT_ALLOWED");
      const linked = await file(userId, row, entry);
      return resolve(row, action, "recorded", entry, {
        kind: "unlink",
        entry,
        previousState,
        linked,
      });
    }
    case "assign": {
      const type = body.entryType ?? (row.kind ? KIND_ENTRY_TYPE[row.kind] : undefined);
      const facts = type && body.entryId ? await entryFacts(userId, type, body.entryId) : null;
      if (!facts) throw new AppError("No such entry", 404, "MAIL_RESULT_ENTRY_NOT_FOUND");
      const { startDay: _s, number: _n, ...entry } = facts as typeof facts & { number?: unknown };
      const linked = await file(userId, row, entry);
      return resolve(
        row,
        action,
        "recorded",
        entry,
        { kind: "unlink", entry, previousState, previousEntry: row.existingEntry, linked },
        { existingEntry: json(entry) }
      );
    }
    case "create":
      return create(userId, row, body, previousState);
    case "applyUpdate":
    case "applyCancellation":
      return apply(userId, row, action, change!, previousState);
    case "dismiss":
      if (row.messageId) await dismissMessage(userId, row.messageId, body.reason);
      return resolve(
        row,
        action,
        previousState,
        null,
        { kind: "dismiss", previousState },
        {
          dismissReason: body.reason ?? null,
        }
      );
  }
}

async function create(
  userId: string,
  row: MailImportResult,
  body: ActionBody,
  previousState: ResultState
): Promise<ActionAnswer> {
  const payload = await payloadOf(row);
  const facts = extractFacts(payload);
  // The re-check on save: a booking recorded since the evaluation is never created twice.
  const match = await findExisting(userId, facts);
  if (match) return alreadyRecorded(row, match.entry);
  const tripId = await resolveTrip(userId, body, facts);
  let created: Created;
  try {
    created = await createFromPayload(userId, row.kind ?? "", payload, row.documentId, tripId);
  } catch (error) {
    if (error instanceof AlreadyRecorded) return alreadyRecorded(row, error.entry);
    throw error;
  }
  return resolve(
    row,
    "create",
    "recorded",
    created.entry,
    { kind: "create", created: created.undo, previousState },
    { existingEntry: json(created.entry) }
  );
}

async function writeFields(
  userId: string,
  target: EntryRefView,
  values: Record<string, string | null>
): Promise<void> {
  if (target.type === "flight") {
    const answer = await callHandler(updateFlightHandler, {
      userId,
      params: { id: target.id },
      body: values,
    });
    if (answer.status >= 400) throw new AppError("The flight could not be changed", answer.status);
    return;
  }
  if (hasEntryWrites(target.type)) {
    await updateEntry(userId, target.type, target.id, values);
    return;
  }
  const stay = await prisma.lodgingStay.findFirst({ where: { id: target.id, userId } });
  if (!stay) throw new AppError("No such entry", 404, "MAIL_RESULT_ENTRY_NOT_FOUND");
  await updateStayRecord(userId, stay, updateStaySchema.parse(values), "machine");
}

/** Field by field: stored JSON (jsonb) does not keep key order. */
const sameFields = (a: ChangeView["fields"], b: ChangeView["fields"]) =>
  a.length === b.length &&
  a.every((f, i) => f.field === b[i].field && f.before === b[i].before && f.after === b[i].after);

/** Whether every field the action wrote still holds the written value. */
async function stillApplied(
  userId: string,
  target: EntryRefView,
  fields: ChangeView["fields"]
): Promise<boolean> {
  const now = await currentValues(userId, target);
  return fields.every((f) => same(now[f.field] ?? null, f.after));
}

async function unlinkQuietly(userId: string, row: MailImportResult, entry: EntryRefView) {
  if (!row.documentId) return;
  await unlinkFromEntry(userId, row.documentId, {
    type: entry.type as EntryType,
    id: entry.id,
  }).catch(() => undefined);
}

const valuesOf = (fields: ChangeView["fields"], side: "before" | "after") =>
  Object.fromEntries(fields.map((f) => [f.field, f[side]]));

async function apply(
  userId: string,
  row: MailImportResult,
  action: "applyUpdate" | "applyCancellation",
  change: ChangeView,
  previousState: ResultState
): Promise<ActionAnswer> {
  // Read again now: a change the user made since the evaluation is not overwritten blindly.
  const fresh = await buildChange(userId, change.intent, change.target, await payloadOf(row));
  if (!sameFields(fresh.fields, change.fields)) {
    await prisma.mailImportResult.update({ where: { id: row.id }, data: { change: json(fresh) } });
    throw new AppError("The entry changed since; read the result again", 409, "MAIL_RESULT_STALE");
  }
  // Filed first: a filing failure then leaves the entry as it was.
  const linked = await file(userId, row, change.target);
  try {
    await writeFields(userId, change.target, valuesOf(change.fields, "after"));
  } catch (error) {
    if (linked) await unlinkQuietly(userId, row, change.target);
    throw error;
  }
  return resolve(row, action, "recorded", change.target, {
    kind: "restore",
    target: change.target,
    fields: change.fields,
    linked,
    previousState,
  });
}

async function undoActionNow(userId: string, undoToken: string): Promise<MailImportResult> {
  const row = await prisma.mailImportResult.findFirst({ where: { userId, undoToken } });
  if (!row || !row.resolution) throw new AppError("No such undo", 404, "MAIL_UNDO_NOT_FOUND");
  const undo = row.undoData as unknown as UndoData;
  const unlink = async (entry: EntryRefView) => {
    if (!row.documentId) return;
    try {
      await unlinkFromEntry(userId, row.documentId, {
        type: entry.type as EntryType,
        id: entry.id,
      });
    } catch (error) {
      if (!(error instanceof AppError && error.code === "DOCUMENT_LINK_NOT_FOUND")) throw error;
    }
  };
  let existingEntry: unknown = row.existingEntry;
  switch (undo.kind) {
    case "unlink":
      if (undo.linked !== false) await unlink(undo.entry);
      if (undo.previousEntry !== undefined) existingEntry = undo.previousEntry;
      break;
    case "create":
      await undoCreate(userId, undo.created, row.resolvedAt ?? row.updatedAt);
      existingEntry = null;
      break;
    case "restore": {
      // Only what the action wrote is put back, and only while it is still what it wrote.
      if (!(await stillApplied(userId, undo.target, undo.fields))) {
        throw new AppError("The entry was edited since", 409, "MAIL_UNDO_STALE");
      }
      // Unlinked first: a retry after a failed restore still finds the written values in place.
      if (undo.linked) await unlink(undo.target);
      await writeFields(userId, undo.target, valuesOf(undo.fields, "before"));
      break;
    }
    case "dismiss":
      if (row.messageId) {
        await prisma.mailIntakeMessage.update({
          where: { id: row.messageId },
          data: { dismissedAt: null },
        });
      }
      break;
  }
  return prisma.mailImportResult.update({
    where: { id: row.id },
    data: {
      state: undo.previousState,
      existingEntry: existingEntry ? json(existingEntry) : Prisma.JsonNull,
      resolution: null,
      resolvedAt: null,
      resolvedEntry: Prisma.JsonNull,
      auto: false,
      undoToken: null,
      undoData: Prisma.JsonNull,
      dismissReason: null,
    },
  });
}
