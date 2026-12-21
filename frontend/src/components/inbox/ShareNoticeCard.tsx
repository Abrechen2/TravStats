import { useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../hooks/useTranslation";
import { formatDateTime } from "../../lib/format";
import { dateLocaleForLanguage } from "../../lib/units";
import type { ShareNotice } from "../../types/sharing";
import ChangeDiffView, { type ChangeEntry } from "../ChangeDiffView";
import { distinctPair, formatShareValue, shareFieldLabel } from "../sharing/noticeValues";
import { locationPhrase, plainChanges, possessive } from "../sharing/plainChanges";
import { Button, Card, Pill } from "../ui";
import InlineError from "../ui/InlineError";

const NS = "sharing:inbox.notices";
const INLINE = 3;
/** Where the consent that took a trip without a question is given (CompanionsSection's address). */
const SHARING_SETTINGS_PATH = "/settings/freunde#accounts";
const KIND_COLOR: Record<ShareNotice["kind"], string> = {
  shared: "var(--ts-info)",
  created: "var(--ts-good)",
  updated: "var(--ts-info)",
  deleted: "var(--ts-warn)",
  left: "var(--ts-muted)",
  conflict: "var(--ts-warn)",
  "add-request": "var(--ts-info)",
};

/**
 * One notice about a shared trip (owner decision 3, 2026-10-09: changes are
 * applied at once and the others are told, with undo). Since the rework
 * (spec 2026-10-16, D12) it wears the pending-update card's anatomy — kind
 * pill, actor and time, the entry, three changes inline and the rest behind
 * Details — and undo is the primary action while it is still possible. Values
 * arrive formatted on the place's clock and are shown as given.
 *
 * Across servers (spec 2026-10-20, F-S4d) the author can be a person on another
 * server, named with it — „Ben (andere.instanz.tld)" — and a `conflict` notice
 * (changed at the same time, nothing overwritten) shows the reader's value and
 * theirs with the two answers „Ihre übernehmen" / „Meine behalten". Since F-S4e a member there
 * can ask the reader to offer the trip to someone (`add-request`) — the reader decides on the
 * trip page — and a `left` notice says when the consent was withdrawn, not just the trip left.
 */
export default function ShareNoticeCard({
  notice,
  busy,
  error,
  onRead,
  onUndo,
  onDeleteCopy,
  onResolve,
  onDuplicate,
}: {
  notice: ShareNotice;
  busy: boolean;
  error: string | null;
  onRead: () => void;
  onUndo: () => void;
  onDeleteCopy: () => void;
  onResolve?: (choice: "mine" | "theirs") => void;
  onDuplicate?: (choice: "link" | "keep") => void;
}): JSX.Element {
  const { t, i18n } = useTranslation(["sharing"]);
  const [details, setDetails] = useState(false);
  const locale = dateLocaleForLanguage(i18n.language);
  const after = notice.after ?? {};
  const textKey =
    notice.kind === "deleted" && after.reason === "movedOut"
      ? "movedOut"
      : notice.kind === "created" &&
          after.possibleDuplicate?.twin &&
          !after.possibleDuplicate.resolved
        ? "twinProposal"
        : notice.kind === "created" && after.movedFrom
          ? after.via === "share"
            ? "joinedMovedOnShare"
            : "joinedMoved"
          : notice.kind === "created" && after.joined
            ? "joined"
            : notice.kind === "left" && after.revoked
              ? "leftRevoked"
              : notice.kind === "add-request"
                ? after.person?.origin
                  ? "addRequestFrom"
                  : "addRequest"
                : notice.kind;
  const name = notice.actor
    ? notice.actor.displayName
    : notice.remoteActor
      ? // The copy names `{{name}}`; the actor carries `displayName` (rc.52: "{{name}} (https://…)").
        t(`${NS}.${notice.remoteActor.via ? "remoteNameVia" : "remoteName"}`, {
          name: notice.remoteActor.displayName,
          origin: notice.remoteActor.origin,
          via: notice.remoteActor.via,
        })
      : t(`${NS}.someone`);
  const text = t(`${NS}.${textKey}`, {
    name,
    trip: after.tripName ?? after.possibleDuplicate?.tripName ?? t(`${NS}.unknownTrip`),
    entry: after.label || t(`${NS}.unknownEntry`),
    type: t(`sharing:entityTypes.${notice.entityType ?? "trip"}`),
    from: after.movedFrom?.tripName ?? t(`${NS}.unknownTrip`),
    person: after.person?.displayName ?? "",
    personOrigin: after.person?.origin ?? "",
  });
  const unread = notice.readAt === null;
  const tripLink = notice.entityType === "trip" ? notice.entityKey : (after.tripId ?? null);
  // A join that moved the reader's own entry in can be undone too: it goes back.
  const movedIn = notice.kind === "created" && !!after.movedFrom;
  const conflict = notice.kind === "conflict";
  // A copy of something the reader also holds on another trip: never counted twice unasked.
  const duplicate = notice.kind === "created" ? after.possibleDuplicate : undefined;
  const openDuplicate = !!duplicate && !duplicate.resolved && notice.undoneAt === null;
  const canUndo = (notice.kind === "updated" || movedIn) && notice.undoneAt === null;
  const changes: ChangeEntry[] = notice.changes.map((c) => {
    const [oldValue, newValue] = distinctPair(c.before, c.after, (v, exact) =>
      formatShareValue(v, locale, t, exact)
    );
    return { field: c.field, type: "changed", oldValue, newValue };
  });

  const plainConflict = conflict
    ? plainChanges(
        notice.changes.map((c) => ({
          key: c.field,
          field: c.field,
          here: c.before,
          there: c.after,
        })),
        locale,
        t
      )
    : { rows: [], hidden: [] };
  // Both values on the buttons: the one value when a single row differs, else how many there are.
  const single = plainConflict.rows.length === 1 ? plainConflict.rows[0] : null;
  const manyCount = Math.max(plainConflict.rows.length, notice.changes.length);
  const owner = possessive(name, i18n.language);

  return (
    <Card
      data-testid="share-notice"
      style={unread ? { borderColor: "var(--ts-accent)" } : undefined}
    >
      <div className="flex flex-col" style={{ gap: "var(--ts-space-md)" }}>
        <div className="flex flex-wrap items-center justify-between" style={{ gap: 8 }}>
          <div className="flex items-center" style={{ gap: 8 }}>
            <Pill color={KIND_COLOR[notice.kind]}>{t(`${NS}.kinds.${notice.kind}`)}</Pill>
            <span className="t-caption">
              {name} · {formatDateTime(notice.createdAt)}
            </span>
          </div>
          {notice.undoneAt && (
            <span className="t-caption">
              {t(
                `${NS}.${notice.kind === "deleted" ? "copyGone" : notice.kind === "conflict" ? "resolved" : "undone"}`
              )}
            </span>
          )}
        </div>
        {after.label && (
          <h3 style={{ fontSize: 16, fontWeight: 600, color: "var(--ts-text-bright)" }}>
            {after.label}
          </h3>
        )}
        <p className="text-sm" style={{ fontWeight: unread ? 600 : 400 }}>
          {text}
        </p>
        {duplicate && (!duplicate.twin || duplicate.resolved) && (
          <p className="text-sm" data-testid="share-possible-duplicate">
            {duplicate.resolved
              ? t(`${NS}.duplicate${duplicate.resolved === "linked" ? "Linked" : "Kept"}`, {
                  trip: duplicate.tripName,
                })
              : t(`${NS}.possibleDuplicate`, {
                  entry: after.label || t(`${NS}.unknownEntry`),
                  trip: duplicate.tripName,
                })}
          </p>
        )}
        {notice.kind === "shared" && after.linked && (
          <p className="t-caption" data-testid="share-linked">
            {t(`${NS}.linked`, { count: after.linked.matched })}
          </p>
        )}
        {notice.kind === "shared" && after.autoAccepted && (
          <p className="t-caption" data-testid="share-auto-accepted">
            {t(`${NS}.autoAccepted`)}{" "}
            <Link to={SHARING_SETTINGS_PATH}>{t(`${NS}.autoAcceptedSetting`)}</Link>
          </p>
        )}
        {notice.kind === "add-request" && (
          <>
            {after.note && (
              <blockquote
                className="text-sm"
                style={{ fontStyle: "italic" }}
                data-testid="share-add-request-note"
              >
                {after.note}
              </blockquote>
            )}
            <p className="t-caption">{t(`${NS}.addRequestHint`)}</p>
          </>
        )}
        {conflict && plainConflict.rows.length > 0 && (
          <ul className="flex flex-col text-sm" style={{ gap: 4 }}>
            {plainConflict.rows.map((r) => (
              <li key={r.keys.join("+")} data-testid="share-conflict">
                <span className="t-caption">{r.label}: </span>
                {r.location ? (
                  <>
                    <span>{locationPhrase(r.location, locale, t, "locationFrom", { name })}</span>{" "}
                    {r.location.mapUrl && (
                      <a
                        className="t-caption underline"
                        href={r.location.mapUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t("sharing:plain.map")}
                      </a>
                    )}
                  </>
                ) : (
                  <>
                    <span>{t("sharing:plain.mineValue", { value: r.here })}</span>
                    {" · "}
                    <span>{t("sharing:plain.theirsValue", { name, value: r.there })}</span>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {conflict && plainConflict.hidden.length > 0 && (
          <p className="t-caption" data-testid="share-conflict-small">
            {t("sharing:plain.smallDiffs", { count: plainConflict.hidden.length })}
          </p>
        )}
        {!conflict && changes.length > 0 && (
          <ul className="flex flex-col text-sm" style={{ gap: 4 }}>
            {changes.slice(0, INLINE).map((c) => (
              <li key={c.field} data-testid="share-change">
                <span className="t-caption">{shareFieldLabel(c.field, t)}: </span>
                <span style={{ textDecoration: "line-through", opacity: 0.7 }}>{c.oldValue}</span>
                {" → "}
                <span>{c.newValue}</span>
              </li>
            ))}
          </ul>
        )}
        {details && !conflict && (
          <ChangeDiffView
            original={{}}
            proposed={{}}
            changes={changes.slice(INLINE)}
            formatValue={(v) => String(v ?? "—")}
            fieldLabel={(f) => shareFieldLabel(f, t)}
          />
        )}
        {error && <InlineError tone="warning">{error}</InlineError>}
        <div className="flex flex-wrap items-center" style={{ gap: 8 }}>
          {conflict && notice.undoneAt === null && onResolve && (
            <>
              <Button variant="primary" disabled={busy} onClick={() => onResolve("theirs")}>
                {single
                  ? t("sharing:plain.takeTheirs", { owner, value: single.there || single.label })
                  : t("sharing:plain.takeTheirsMany", {
                      owner,
                      count: manyCount,
                    })}
              </Button>
              <Button disabled={busy} onClick={() => onResolve("mine")}>
                {single
                  ? t("sharing:plain.keepMine", { value: single.here || single.label })
                  : t("sharing:plain.keepMineMany", { count: manyCount })}
              </Button>
            </>
          )}
          {openDuplicate && onDuplicate && (
            <>
              {notice.waitingForPeer ? (
                <span className="t-caption" data-testid="share-waiting-for-peer">
                  {t(`${NS}.waitingForPeer`)}
                </span>
              ) : (
                <Button variant="primary" disabled={busy} onClick={() => onDuplicate("link")}>
                  {t(`${NS}.duplicateLink`)}
                </Button>
              )}
              <Button disabled={busy} onClick={() => onDuplicate("keep")}>
                {t(`${NS}.duplicateKeep`)}
              </Button>
            </>
          )}
          {canUndo && (
            <Button variant="primary" disabled={busy} onClick={onUndo}>
              {movedIn ? t(`${NS}.undoMove`, { from: after.movedFrom?.tripName }) : t(`${NS}.undo`)}
            </Button>
          )}
          {notice.kind === "deleted" && notice.undoneAt === null && (
            <Button variant="danger" disabled={busy} onClick={onDeleteCopy}>
              {t(`${NS}.deleteCopy`)}
            </Button>
          )}
          {!conflict && changes.length > INLINE && (
            <Button aria-expanded={details} onClick={() => setDetails((d) => !d)}>
              {t(`${NS}.details`)}
            </Button>
          )}
          {unread && (
            <Button disabled={busy} onClick={onRead}>
              {t(`${NS}.markRead`)}
            </Button>
          )}
          {tripLink && (
            <Link to={`/trips/${tripLink}`} className="text-sm">
              {t(`${NS}.open`)}
            </Link>
          )}
        </div>
      </div>
    </Card>
  );
}
