import { useEffect, useState } from "react";
import { Button } from "../../components/ui";
import { sharingErrorKey } from "../../components/sharing/sharingCopy";
import { useTranslation } from "../../hooks/useTranslation";
import { friendsApi } from "../../lib/api/friends";
import { sharingApi } from "../../lib/api/sharing";
import { logger } from "../../lib/logger";
import type { ShareConsent } from "../../types/sharing";
import { PlanActions, PlanLink, PlanNotice } from "./planLayout";

// The server checks the owner's grant first. The same refusal can therefore mean
// both directions are missing, or just a pending request waiting in this inbox.
async function steps(username: string) {
  const name = username.toLowerCase();
  const { friends, requests } = await friendsApi.list();
  const friend = [...friends, ...requests].find(
    (f) => f.kind === "local" && f.username.toLowerCase() === name
  );
  if (friend) return { friend };
  const { incoming, outgoing } = await sharingApi.listConsents();
  const match = (row: ShareConsent) => row.person.username.toLowerCase() === name;
  return { incoming: incoming.find(match), outgoing: outgoing.find(match) };
}

export function PlanConsentSteps({ username, busy }: { username: string; busy: boolean }) {
  const { t } = useTranslation(["travplan", "sharing"]);
  const [pair, setPair] = useState<Awaited<ReturnType<typeof steps>>>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    steps(username).then(
      (result) => {
        if (live) setPair(result);
      },
      (cause) => {
        logger.warn("Could not check plan sharing permissions", cause);
        if (live) setError(t("sharing:settings.errors.loadFailed"));
      }
    );
    return () => {
      live = false;
    };
  }, [username, t]);
  if (!pair) return error ? <PlanNotice tone="bad">{error}</PlanNotice> : null;
  const { friend, incoming, outgoing } = pair;
  if (friend || (incoming?.status === "accepted" && outgoing?.status === "accepted")) {
    const to =
      friend?.state === "active" ? "/freunde?person=" + encodeURIComponent(friend.key) : "/freunde";
    return (
      <PlanActions>
        <p className="t-caption">{t("members.switches")}</p>
        <PlanLink to={to}>{t("members.friends")}</PlanLink>
      </PlanActions>
    );
  }
  async function ask() {
    setSending(true);
    setError("");
    try {
      const sent = await sharingApi.requestConsent(username);
      setPair({ incoming, outgoing: sent });
    } catch (cause) {
      logger.warn("Failed to request sharing for a plan", cause);
      setError(t(sharingErrorKey(cause, "sharing:settings.errors.requestFailed")));
    } finally {
      setSending(false);
    }
  }
  return (
    <PlanActions>
      {incoming?.status === "pending" ? (
        <PlanLink to={"/pending-updates?tab=sharing&request=" + encodeURIComponent(incoming.id)}>
          {t("members.inbox")}
        </PlanLink>
      ) : (
        incoming?.status !== "accepted" && (
          <p className="t-caption">{t("members.askBack", { name: username })}</p>
        )
      )}
      {outgoing?.status === "pending" ? (
        <p className="t-caption">{t("members.wait", { name: username })}</p>
      ) : (
        outgoing?.status !== "accepted" && (
          <Button disabled={busy || sending} onClick={() => void ask()}>
            {t("members.request", { name: username })}
          </Button>
        )
      )}
      {error && <PlanNotice tone="bad">{error}</PlanNotice>}
    </PlanActions>
  );
}
