/** Why a mail-intake request was refused (forgejo#313). Part of `ApiErrorCode`. */
export type MailIntakeApiErrorCode =
  /** No mailbox is set up for this account (or the instance) (404). */
  | "MAIL_SOURCE_NOT_FOUND"
  /** No such mail, or it belongs to someone else (404). */
  | "MAIL_MESSAGE_NOT_FOUND"
  /** The mail's original is gone, so it cannot be read again (409). */
  | "MAIL_DOCUMENT_GONE"
  /** The admin switched mail intake off or forbade it for accounts (409). */
  | "MAIL_INTAKE_OFF"
  /** A personal mailbox host resolves to a private or loopback address (400). */
  | "MAIL_HOST_BLOCKED"
  /** No such scan candidate, or none of the given ones is still open (404). */
  | "MAIL_CANDIDATE_NOT_FOUND"
  /** A mailbox scan is already running for this source (409). */
  | "MAIL_SCAN_RUNNING"
  /** A sender rule names neither an address nor a domain (400). */
  | "MAIL_RULE_INVALID"
  /** No such sender rule, or it belongs to someone else (404). */
  | "MAIL_RULE_NOT_FOUND"
  /** One import run per account at a time; the answer names the running one (409). */
  | "MAIL_IMPORT_RUNNING"
  /** No such import run, or it belongs to someone else (404). */
  | "MAIL_IMPORT_RUN_NOT_FOUND"
  /** None of the given ids is a mail or candidate of this account (404). */
  | "MAIL_RESULT_NOTHING_TO_DO"
  /** No such import result (404). */
  | "MAIL_RESULT_NOT_FOUND"
  /** The action is not among the result's allowed actions (409). */
  | "MAIL_RESULT_ACTION_NOT_ALLOWED"
  /** The entry changed since the evaluation; the result now shows the fresh change (409). */
  | "MAIL_RESULT_STALE"
  /** The result was already resolved with another action (409). */
  | "MAIL_RESULT_RESOLVED"
  /** The entry to assign to is not the account's (404). */
  | "MAIL_RESULT_ENTRY_NOT_FOUND"
  /** The booking is already recorded; nothing was created (409, names the entry). */
  | "ALREADY_RECORDED"
  /** Unknown, used or superseded undo token (404). */
  | "MAIL_UNDO_NOT_FOUND"
  /** The created entry was edited since, so undo deletes nothing (409). */
  | "MAIL_UNDO_STALE";
