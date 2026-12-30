import { useCallback, useEffect, useState } from "react";

import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "../../hooks/useTranslation";
import { useTravPlanVisible } from "../../hooks/useTravPlanVisible";
import { travplanApi, type PlanInvitation } from "../../lib/api/travplan";
import { sharingApi } from "../../lib/api/sharing";
import { sharingRemoteApi } from "../../lib/api/sharingRemote";
import { logger } from "../../lib/logger";
import { useToastStore } from "../../store/toastStore";
import type { ShareConsent, ShareNotice } from "../../types/sharing";
import { shareFieldLabel } from "../sharing/noticeValues";
import { sharingErrorKey, staleUndoFields } from "../sharing/sharingCopy";
import { GlobeLoader } from "../GlobeLoader";
import { Button, Card, EmptyState, InlineError } from "../ui";
import ShareNoticeCard from "./ShareNoticeCard";
import { ShareNoticeDoneBox } from "./ShareNoticeDoneBox";
import { isNoticeOpen } from "./noticeDone";
import ReceivedRemoteOffers from "../sharing/ReceivedRemoteOffers";
import ReceivedLinkProposals from "../sharing/ReceivedLinkProposals";
import PendingChangesSection from "./PendingChangesSection";
import BusinessHoldsSection from "./BusinessHoldsSection";
import { reportPageError } from "../../store/pageErrorStore";

const NS = "sharing:inbox";

/**
 * "Geteilte Reisen" — the Posteingang tab for trip sharing (design
 * 2026-10-09): consent requests waiting for the reader's answer, and notices
 * about shared trips — what another member changed, with undo (S2). A failed load is a failure state with a retry, never an
 * empty inbox; a failed answer keeps the request and says why.
 */
export default function SharingTab({
  onCount,
}: {
  /** The number for the tab label: open requests plus unread notices. */
  onCount?: (count: number) => void;
} = {}): JSX.Element {
  const { t } = useTranslation(["sharing", "common"]);
  const addToast = useToastStore((state) => state.addToast);
  const [requests, setRequests] = useState<ShareConsent[] | null>(null);
  const [params] = useSearchParams();
  const requested = params.get("request");
  const [reciprocal, setReciprocal] = useState<ShareConsent[]>([]);
  const [notices, setNotices] = useState<ShareNotice[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  // Trips offered from other servers wait here too (2026-11-24): the badge counted them while
  // the inbox did not show them, and a received trip went unnoticed.
  const [remoteOn, setRemoteOn] = useState(false);
  const [localCount, setLocalCount] = useState(0);
  const [offerCount, setOfferCount] = useState(0);
  // Local link proposals count like offers (Codex P1, 2026-11-27).
  const [proposalCount, setProposalCount] = useState(0);
  // Held changes of linked trips (owner, 2026-11-28): one per trip and sender, at the top.
  const [pendingCount, setPendingCount] = useState(0);
  // Business visits held back for the reader's release (2026-12-04): one per trip.
  const [businessCount, setBusinessCount] = useState(0);

  // Local plan membership is independent of trip copies. A failed invitations
  // request must leave ordinary sharing requests answerable.
  const planning = useTravPlanVisible();
  const [invites, setInvites] = useState<PlanInvitation[] | "failed" | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setInvites(null);
    if (!planning) return;
    travplanApi.invitations().then(
      (rows) => {
        if (live) setInvites(rows);
      },
      (error) => {
        logger.warn("Failed to load local planning invitations", error);
        if (live) setInvites("failed");
      }
    );
    return () => {
      live = false;
    };
  }, [planning, retry]);
  const planCount = planning && Array.isArray(invites) ? invites.length : 0;
  const loaded = requests !== null && (!planning || invites !== null);
  const openCount =
    localCount + offerCount + proposalCount + pendingCount + businessCount + planCount;
  useEffect(() => {
    if (loaded) onCount?.(openCount);
  }, [onCount, loaded, openCount]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const status = await sharingRemoteApi.status();
        if (!cancelled) setRemoteOn(status.available);
      } catch (error) {
        logger.warn("Failed to read whether trips can come from other servers:", error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const [consents, list] = await Promise.all([
        sharingApi.listConsents(),
        sharingApi.listNotices(),
      ]);
      const pending = consents.incoming.filter((c) => c.status === "pending");
      setRequests(pending);
      const asked = new Set(
        consents.outgoing
          .filter((c) => c.status === "pending" || c.status === "accepted")
          .map((c) => c.person.id)
      );
      setReciprocal(
        consents.incoming.filter((c) => c.status === "accepted" && !asked.has(c.person.id))
      );
      setNotices(list);
      setLoadFailed(false);
      setLocalCount(pending.length + list.filter((n) => n.readAt === null).length);
    } catch (error) {
      logger.error("Failed to load sharing inbox:", error);
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const answer = async (consent: ShareConsent, action: "accept" | "decline"): Promise<void> => {
    setBusy(consent.id);
    try {
      await sharingApi.answerConsent(consent.id, action);
      addToast(
        "success",
        t(`${NS}.messages.${action === "accept" ? "accepted" : "declined"}`, {
          name: consent.person.displayName,
        })
      );
      await load();
    } catch (error) {
      logger.error("Failed to answer consent:", error);
      reportPageError(t(sharingErrorKey(error, `${NS}.errors.answerFailed`)));
      await load();
    } finally {
      setBusy(null);
    }
  };

  const askBack = async (consent: ShareConsent) => {
    setBusy(consent.id);
    try {
      const sent = await sharingApi.requestConsent(consent.person.username);
      addToast("success", t("sharing:settings.request.sent", { name: sent.person.displayName }));
      await load();
    } catch (error) {
      logger.warn("Failed to request sharing in return", error);
      reportPageError(t(sharingErrorKey(error, "sharing:settings.errors.requestFailed")));
    } finally {
      setBusy(null);
    }
  };

  const markRead = async (notice: ShareNotice): Promise<void> => {
    setBusy(notice.id);
    try {
      await sharingApi.markNoticeRead(notice.id);
      await load();
    } catch (error) {
      logger.error("Failed to mark notice read:", error);
      reportPageError(t(sharingErrorKey(error, `${NS}.errors.markReadFailed`)));
    } finally {
      setBusy(null);
    }
  };

  /**
   * Undo a change on the reader's own copy, or delete the own copy after a
   * delete. A refusal stays on the notice in its own words — a stale undo
   * names the facts that changed since.
   */
  const act = async (notice: ShareNotice, action: "undo" | "deleteCopy"): Promise<void> => {
    setBusy(notice.id);
    setRowErrors(({ [notice.id]: _gone, ...rest }) => rest);
    try {
      let message = "undone";
      if (action === "undo") await sharingApi.undoNotice(notice.id);
      else message = (await sharingApi.deleteOwnCopy(notice.id)).kept ? "ownKept" : "copyDeleted";
      addToast("success", t(`${NS}.messages.${message}`));
      await load();
    } catch (error) {
      logger.error(`Failed to ${action} share notice:`, error);
      const fields = staleUndoFields(error).map((f) => shareFieldLabel(f, t));
      const message =
        fields.length > 0
          ? t("sharing:errors.undoStaleFields", { fields: fields.join(", ") })
          : t(
              sharingErrorKey(
                error,
                `${NS}.errors.${action === "undo" ? "undoFailed" : "deleteCopyFailed"}`
              )
            );
      setRowErrors((prev) => ({ ...prev, [notice.id]: message }));
      reportPageError(message);
    } finally {
      setBusy(null);
    }
  };

  /**
   * Answer a conflict with another server. A refusal stays on the notice in its
   * own words — an answer against a copy that moved since names the facts.
   */
  const resolve = async (notice: ShareNotice, choice: "mine" | "theirs"): Promise<void> => {
    setBusy(notice.id);
    setRowErrors(({ [notice.id]: _gone, ...rest }) => rest);
    try {
      const answer = await sharingApi.resolveConflict(notice.id, choice);
      addToast(
        "success",
        t(`${NS}.messages.${answer.alreadySettled ? "alreadySettled" : "resolved"}`)
      );
      await load();
    } catch (error) {
      logger.error("Failed to resolve share conflict:", error);
      const fields = staleUndoFields(error, "SHARE_REMOTE_CONFLICT_STALE").map((f) =>
        shareFieldLabel(f, t)
      );
      const message =
        fields.length > 0
          ? t("sharing:errors.conflictStaleFields", { fields: fields.join(", ") })
          : t(sharingErrorKey(error, `${NS}.errors.resolveFailed`));
      // A stale conflict was refreshed to the current values (rc.52): re-read it, so the card
      // shows what is really there and its buttons answer, instead of failing again.
      if (fields.length > 0) await load();
      setRowErrors((prev) => ({ ...prev, [notice.id]: message }));
      reportPageError(message);
    } finally {
      setBusy(null);
    }
  };

  /** "Merge all identical": one request, the counts as one toast, a failure on the page. */
  const linkIdentical = async (): Promise<void> => {
    setBusy("link-identical");
    try {
      const done = await sharingApi.linkIdenticalTwins();
      addToast(
        "success",
        t(`${NS}.messages.twinsLinked`, {
          linked: done.linked,
          waiting: done.waitingForPeer,
          skipped: done.skipped,
        })
      );
      await load();
    } catch (error) {
      logger.error("Failed to merge the identical twins:", error);
      reportPageError(t(sharingErrorKey(error, `${NS}.errors.linkIdenticalFailed`)));
    } finally {
      setBusy(null);
    }
  };

  /** Answer "possibly a duplicate": link the two entries, or keep both. */
  const answerDuplicate = async (notice: ShareNotice, choice: "link" | "keep"): Promise<void> => {
    setBusy(notice.id);
    setRowErrors(({ [notice.id]: _gone, ...rest }) => rest);
    try {
      await sharingApi.resolveDuplicate(notice.id, choice);
      addToast(
        "success",
        t(`${NS}.messages.${choice === "link" ? "duplicateLinked" : "duplicateKept"}`)
      );
      await load();
    } catch (error) {
      logger.error("Failed to answer a possible duplicate:", error);
      const message = t(sharingErrorKey(error, `${NS}.errors.duplicateFailed`));
      setRowErrors((prev) => ({ ...prev, [notice.id]: message }));
      reportPageError(message);
    } finally {
      setBusy(null);
    }
  };

  const card = (notice: ShareNotice) => (
    <ShareNoticeCard
      key={notice.id}
      notice={notice}
      busy={busy === notice.id}
      error={rowErrors[notice.id] ?? null}
      onRead={() => void markRead(notice)}
      onUndo={() => void act(notice, "undo")}
      onDeleteCopy={() => void act(notice, "deleteCopy")}
      onResolve={(choice) => void resolve(notice, choice)}
      onDuplicate={(choice) => void answerDuplicate(notice, choice)}
    />
  );
  // Open notices keep their full card; done ones collapse into the "Erledigt" box (rc.52).
  const openNotices = (notices ?? []).filter(isNoticeOpen);
  const doneNotices = (notices ?? []).filter((n) => !isNoticeOpen(n));
  const identicalCount = openNotices.filter((n) => n.identicalTwin).length;

  const offers = (
    <>
      {planning && invites === "failed" && (
        <InlineError>
          {t(`${NS}.planning.failed`)}{" "}
          <Button onClick={() => setRetry((n) => n + 1)}>{t(`${NS}.errors.retry`)}</Button>
        </InlineError>
      )}
      {planCount > 0 && Array.isArray(invites) && (
        <Card>
          {invites.map((i) => (
            <p key={i.memberId} className="t-body">
              {t(`${NS}.planning.invited`, { name: i.ownerName, plan: i.planName })}
            </p>
          ))}
          <Link to="/plan">{t(`${NS}.planning.open`)}</Link>
        </Card>
      )}
      {reciprocal.length > 0 && (
        <details>
          <summary>{t(`${NS}.requests.returnTitle`)}</summary>
          {reciprocal.map((c) => (
            <Button key={c.id} disabled={busy !== null} onClick={() => void askBack(c)}>
              {t(`${NS}.requests.askBack`, { name: c.person.username })}
            </Button>
          ))}
        </details>
      )}
      <BusinessHoldsSection onCount={setBusinessCount} />
      <PendingChangesSection onCount={setPendingCount} />
      <ReceivedLinkProposals onCount={setProposalCount} />
      {remoteOn && <ReceivedRemoteOffers onCount={setOfferCount} />}
    </>
  );
  if (loadFailed) {
    return (
      <EmptyState
        kind="degraded"
        title={t(`${NS}.errors.loadFailed`)}
        description={t(`${NS}.errors.loadFailedHint`)}
        action={<Button onClick={() => void load()}>{t(`${NS}.errors.retry`)}</Button>}
      />
    );
  }
  if (requests === null || notices === null) {
    return (
      <div className="flex justify-center py-12">
        <GlobeLoader size={120} label={t("common:loading.default")} />
      </div>
    );
  }
  if (requests.length === 0 && notices.length === 0) {
    return (
      <>
        {offers}
        {loaded && invites !== "failed" && openCount === 0 && (
          <EmptyState
            kind="nothing"
            title={t(`${NS}.empty.title`)}
            description={t(`${NS}.empty.description`)}
          />
        )}
      </>
    );
  }

  return (
    <div className="space-y-6">
      <p className="t-caption">{t(`${NS}.description`)}</p>
      {offers}
      {requests.length > 0 && (
        <section aria-label={t(`${NS}.requests.title`)} className="space-y-3">
          <h2 className="t-label-mono">{t(`${NS}.requests.title`)}</h2>
          {[...requests]
            .sort((a, b) => Number(b.id === requested) - Number(a.id === requested))
            .map((consent) => (
              <Card key={consent.id} data-testid="share-request">
                <p className="mb-3 text-sm">
                  {t(`${NS}.requests.body`, {
                    name: consent.person.displayName,
                    username: consent.person.username,
                  })}
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="primary"
                    disabled={busy === consent.id}
                    onClick={() => void answer(consent, "accept")}
                  >
                    {t(`${NS}.requests.accept`)}
                  </Button>
                  <Button
                    disabled={busy === consent.id}
                    onClick={() => void answer(consent, "decline")}
                  >
                    {t(`${NS}.requests.decline`)}
                  </Button>
                </div>
              </Card>
            ))}
        </section>
      )}
      {notices.length > 0 && (
        <section aria-label={t(`${NS}.notices.title`)} className="space-y-3">
          <h2 className="t-label-mono">{t(`${NS}.notices.title`)}</h2>
          {identicalCount > 0 && (
            <Button
              variant="primary"
              disabled={busy !== null}
              onClick={() => void linkIdentical()}
              data-testid="share-link-identical"
            >
              {t(`${NS}.notices.linkIdentical`, { count: identicalCount })}
            </Button>
          )}
          {openNotices.map(card)}
          <ShareNoticeDoneBox notices={doneNotices} renderCard={card} />
        </section>
      )}
    </div>
  );
}
