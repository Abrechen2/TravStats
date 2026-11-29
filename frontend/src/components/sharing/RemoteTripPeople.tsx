import { useCallback, useEffect, useRef, useState } from "react";
import type { JSX } from "react";

import { useBetaFeatures } from "../../hooks/useBetaFeatures";
import { useTranslation } from "../../hooks/useTranslation";
import { sharingRemoteApi } from "../../lib/api/sharingRemote";
import { useDisplayFormat } from "../../lib/format";
import { logger } from "../../lib/logger";
import { useTripSharingStore } from "../../store/tripSharingStore";
import type {
  AddRequestBody,
  CreatedRemoteInvite,
  RemoteMember,
  RemoteMemberState,
  RosterPerson,
  TripRemoteSharing,
} from "../../types/sharingRemote";
import { Button, Pill } from "../ui";
import DetailSection from "../ui/DetailSection";
import { Field, Input } from "../ui/Field";
import RemoteAddRequest from "./RemoteAddRequest";
import RemoteCompanionLink from "./RemoteCompanionLink";
import RemotePersonField from "./RemotePersonField";
import RemoteTripRoster, { RosterDecision } from "./RemoteTripRoster";
import { Link } from "react-router-dom";
import { pendingCountFor, usePendingChanges } from "./usePendingChanges";
import { linkBadge, originHost, rosterEntryOf } from "./remoteLinkRow";
import { remoteSharingError, type RemoteSharingError } from "./remoteSharingCopy";
import InlineError from "../ui/InlineError";

const NS = "sharing:remote.trip";

/** The reasons the server names; anything else reads as the generic one. */
const KNOWN_REASONS = new Set([
  "entries-too-large",
  "entries-unattributed",
  "restore",
  "restore-invited",
  "off",
  "peer-blocked",
  "repinned",
  "unreachable",
]);
/** Entries that did not travel to someone on the trip, said beside where their changes stand. */
const LOSS_REASONS = new Set(["entries-too-large", "entries-unattributed"]);
/** Why a change was not delivered: the other server's answer, or too large to send at all. */
const KNOWN_REFUSALS = new Set(["schema", "not-member", "consent", "too-large"]);
/** A retry caused by an error on this server or on theirs, each with its own sentence. */
const SERVER_ERRORS: Readonly<Record<string, string>> = {
  "local-error": "retryingLocal",
  "remote-error": "retryingRemote",
  // Their server holds the membership until its person there confirms it again (F-S4e).
  "suspended-there": "retryingHeld",
};
/** States whose member receives changes, so where those changes stand is the line to show. */
const RECEIVING = new Set<RemoteMemberState>(["active", "unreachable"]);

/**
 * The trip's people on other servers (spec 2026-10-20 §7, phases F-S4c/F-S4d), inside "Reisende":
 * each with their server and state — invited, on the trip, declined — and, for someone on the
 * trip, where the changes made here stand on their way to them: arrived, on the way, retried
 * since when, unreachable since when, or refused and why. Each its own sentence, so a member who
 * silently holds nothing cannot happen. The caller's paired people can be offered the
 * trip from here, or anyone with a code for this trip. Drawn only behind the beta key and while
 * the server has the feature on; a trip that came from another server names it and offers nobody.
 *
 * Since F-S4e: who else is on the trip on other servers, with a yes or no to each newcomer
 * (`RemoteTripRoster`); a confirmation for memberships held after a restore, a blocked server or
 * a new key; dismissing a refused change; and, on a trip from elsewhere, asking its home to add
 * someone (`RemoteAddRequest`).
 */
export default function RemoteTripPeople({
  tripId,
  standalone = false,
  offerControls = true,
  bare = false,
}: {
  tripId: string;
  /** Without the people section around it (nobody local to list): brings its own frame. */
  standalone?: boolean;
  /**
   * The ways to offer the trip (paired people, a name on another server, a
   * code). The overview leaves them out — they are used rarely and live in the
   * head's "Mehr" menu; the people already on the trip stay on the page.
   */
  offerControls?: boolean;
  /** Inside a dialog that carries the title: no heading, no section frame. */
  bare?: boolean;
}): JSX.Element | null {
  const { t } = useTranslation(["sharing"]);
  const fmt = useDisplayFormat();
  const { isFeatureVisible } = useBetaFeatures();
  const visible = isFeatureVisible("federatedTripSharing");
  const [view, setView] = useState<{ tripId: string; value: TripRemoteSharing } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<RemoteSharingError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedRemoteInvite | null>(null);
  const latest = useRef(0);
  // A change made elsewhere (the head's offer dialog) bumps this, and the list reloads.
  const revision = useTripSharingStore((st) => st.revision[tripId] ?? 0);

  const pending = usePendingChanges(tripId, revision, visible);

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const status = await sharingRemoteApi.status();
      const next = status.available ? await sharingRemoteApi.tripSharing(tripId) : null;
      if (request !== latest.current) return;
      setView(next ? { tripId, value: next } : null);
      setLoadFailed(false);
    } catch (error) {
      if (request !== latest.current) return;
      logger.error("Failed to load the trip's people on other servers:", error);
      setLoadFailed(true);
    }
  }, [tripId]);

  useEffect(() => {
    if (visible) void load();
  }, [load, visible, revision]);

  if (!visible) return null;
  const current = view?.tripId === tripId ? view.value : null;
  if (!current && !loadFailed) return null;

  const run = async (action: () => Promise<void>, fallbackKey: string): Promise<void> => {
    setBusy(true);
    setFailure(null);
    setNotice(null);
    try {
      await action();
      await load();
    } catch (error) {
      logger.error("Cross-server trip sharing action failed:", error);
      setFailure(remoteSharingError(error, fallbackKey));
    } finally {
      setBusy(false);
    }
  };

  const offer = (remoteId: string, name: string, origin: string): void =>
    void run(async () => {
      await sharingRemoteApi.offerTrip(tripId, remoteId);
      setNotice(t(`${NS}.offered`, { name, origin }));
    }, `${NS}.errors.offerFailed`);

  const offerByName = async (origin: string, username: string): Promise<boolean> => {
    let ok = false;
    await run(async () => {
      const member = await sharingRemoteApi.offerTrip(tripId, { origin, username });
      setNotice(t(`${NS}.offered`, { name: member.displayName, origin: member.origin }));
      ok = true;
    }, `${NS}.errors.offerFailed`);
    return ok;
  };

  const createCode = (): void =>
    void run(async () => {
      setCreated(await sharingRemoteApi.createTripInvite(tripId));
    }, "sharing:remote.errors.createFailed");

  const decide = (person: RosterPerson, decision: "accepted" | "declined"): void =>
    void run(async () => {
      await sharingRemoteApi.decideRosterPerson(tripId, person.ref, decision);
    }, `${NS}.errors.rosterFailed`);

  const reconfirm = (): void =>
    void run(async () => {
      await sharingRemoteApi.reconfirm(tripId);
      setNotice(t(`${NS}.reconfirmed`));
    }, `${NS}.errors.reconfirmFailed`);

  const dismiss = (m: RemoteMember): void =>
    void run(async () => {
      await sharingRemoteApi.dismissParked(tripId, m.id);
    }, `${NS}.errors.dismissFailed`);

  const requestAddition = async (body: AddRequestBody): Promise<boolean> => {
    let ok = false;
    await run(async () => {
      const done = await sharingRemoteApi.requestAddition(tripId, body);
      setNotice(t(`${NS}.addRequest.sent`, { name: body.displayName, origin: done.origin }));
      ok = true;
    }, `${NS}.errors.addRequestFailed`);
    return ok;
  };

  const reasonLine = (m: RemoteMember): string | null =>
    m.stateReason
      ? t(`${NS}.reason.${KNOWN_REASONS.has(m.stateReason) ? m.stateReason : "other"}`, {
          name: m.displayName,
          origin: m.origin,
        })
      : null;

  const deliveryLine = (m: RemoteMember): string => {
    const d = m.delivery;
    // A catch-up the other server does not know yet (it needs an update): not a refused change.
    if (d.state === "rejected" && d.reason === "unsupported")
      return t(`${NS}.delivery.unsupported`, { name: m.displayName, origin: m.origin });
    if (d.state === "rejected")
      return t(`${NS}.delivery.rejected`, {
        name: m.displayName,
        entry: d.label ?? t(`${NS}.delivery.unknownEntry`),
        why: t(
          `${NS}.delivery.why.${d.reason && KNOWN_REFUSALS.has(d.reason) ? d.reason : "other"}`
        ),
      });
    // A failure of one of the two servers themselves is not the other one's silence.
    const variant =
      d.state === "retrying" && d.reason && SERVER_ERRORS[d.reason]
        ? SERVER_ERRORS[d.reason]
        : d.state;
    return t(`${NS}.delivery.${variant}`, {
      name: m.displayName,
      origin: m.origin,
      date: d.stateSince ? fmt.date(d.stateSince) : "",
    });
  };

  /** The member's own sentence: a suspension's reason, else where the changes stand. */
  const statusLines = (m: RemoteMember): string[] => {
    if (RECEIVING.has(m.state)) {
      const loss = m.stateReason && LOSS_REASONS.has(m.stateReason) ? reasonLine(m) : null;
      return [deliveryLine(m), ...(loss ? [loss] : [])];
    }
    return [reasonLine(m) ?? t(`${NS}.since`, { date: fmt.dateTime(m.stateSince) })];
  };

  // Without the offer controls, a trip with nobody on other servers has
  // nothing to say here: no empty heading.
  if (
    !offerControls &&
    !loadFailed &&
    !current?.homeOrigin &&
    !current?.members.length &&
    !current?.reconfirmable &&
    !current?.roster.length
  )
    return null;

  const body = (
    <div className="flex flex-col text-sm" style={{ gap: "var(--ts-space-md)" }}>
      {!standalone && !bare && <h3 className="t-label-mono">{t(`${NS}.title`)}</h3>}
      {loadFailed && <InlineError tone="warning">{t(`${NS}.errors.loadFailed`)}</InlineError>}
      {current?.homeOrigin && (
        <p className="t-caption">{t(`${NS}.fromServer`, { origin: current.homeOrigin })}</p>
      )}
      {current && current.members.length > 0 && (
        <ul className="flex flex-col gap-2" data-testid="remote-members">
          {current.members.map((m) => {
            const rostered = rosterEntryOf(m, current.members, current.roster);
            const badge = linkBadge(m, rostered);
            return (
              <li key={m.id} className="flex flex-col gap-1" data-testid="remote-member-row">
                <span className="flex flex-wrap items-center gap-2">
                  <span>
                    {t(`${NS}.linkedWith`, { name: m.displayName, origin: originHost(m.origin) })}
                  </span>
                  <Pill color={badge.color}>{t(`${NS}.${badge.key}`)}</Pill>
                  {pendingCountFor(pending, m) > 0 && (
                    <Link
                      to="/pending-updates"
                      className="t-caption underline"
                      data-testid="remote-pending-count"
                    >
                      {t(`${NS}.badge.pendingCount`, { count: pendingCountFor(pending, m) })}
                    </Link>
                  )}
                </span>
                {statusLines(m).map((line) => (
                  <span key={line} className="t-caption" data-testid="remote-member-status">
                    {line}
                  </span>
                ))}
                {rostered && <RosterDecision person={rostered} busy={busy} onDecide={decide} />}
                <RemoteCompanionLink tripId={tripId} member={m} busy={busy} run={run} />
                {m.delivery.state === "rejected" && (
                  <span>
                    <Button disabled={busy} onClick={() => dismiss(m)}>
                      {t(`${NS}.dismiss`)}
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {current?.reconfirmable && (
        <div className="flex flex-col gap-1" data-testid="remote-reconfirm">
          <p className="t-caption">{t(`${NS}.reconfirmHint`)}</p>
          <div>
            <Button variant="primary" disabled={busy} onClick={reconfirm}>
              {t(`${NS}.reconfirm`)}
            </Button>
          </div>
        </div>
      )}
      {current && (
        <RemoteTripRoster
          roster={current.roster.filter(
            (p) =>
              !current.members.some((m) => rosterEntryOf(m, current.members, current.roster) === p)
          )}
          busy={busy}
          onDecide={decide}
        />
      )}
      {current?.homeOrigin && current.members.some((m) => RECEIVING.has(m.state)) && (
        <RemoteAddRequest
          tripId={tripId}
          homeOrigin={current.homeOrigin}
          busy={busy}
          onSubmit={requestAddition}
        />
      )}
      {current && !current.homeOrigin && offerControls && (
        <>
          {current.offerable.length > 0 && (
            <ul className="flex flex-col gap-2">
              {current.offerable.map((p) => (
                <li key={p.remoteId} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {t(`${NS}.row`, {
                      name: p.displayName,
                      username: p.username,
                      origin: p.origin,
                    })}
                  </span>
                  <Button
                    disabled={busy}
                    onClick={() => offer(p.remoteId, p.displayName, p.origin)}
                  >
                    {t(`${NS}.offer`)}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <RemotePersonField busy={busy} onOffer={offerByName} onCreateCode={createCode} />
          {created && (
            <Field
              label={t("sharing:remote.invites.codeLabel")}
              htmlFor={`trip-invite-code-${tripId}`}
              hint={t("sharing:remote.invites.codeHint", {
                date: fmt.dateTime(created.expiresAt),
              })}
            >
              <Input
                id={`trip-invite-code-${tripId}`}
                readOnly
                value={created.code}
                onFocus={(e) => e.target.select()}
              />
            </Field>
          )}
        </>
      )}
      {failure && (
        <InlineError tone="warning">{t(failure.key, { origin: failure.origin })}</InlineError>
      )}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
  return standalone && !bare ? (
    <DetailSection title={t(`${NS}.title`)}>{body}</DetailSection>
  ) : (
    body
  );
}
