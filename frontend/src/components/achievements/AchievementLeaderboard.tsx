import { useEffect, useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";
import type { LeaderboardEntry } from "../../types";
import { useTranslation } from "../../hooks/useTranslation";
import { useLocale } from "../../hooks/useLocale";
import PageHeader from "../ui/PageHeader";
import { Segmented } from "../ui/Segmented";
import { comparisonApi, comparisonFailureCode } from "../../lib/api/comparison";
import { buildFederatedBoard, type FederatedBoard } from "../../lib/comparison/achievementBoard";
import { logger } from "../../lib/logger";
import { RANK_COLOR } from "./rankColor";
import AchievementFederatedBoard, { friendCompareHref } from "./AchievementFederatedBoard";

type Tab = "server" | "connected";

/**
 * The instance leaderboard. A view of the achievements page rather than a
 * route, so the back link returns to the same filters.
 */
export default function AchievementLeaderboard({
  entries,
  onBack,
}: {
  entries: LeaderboardEntry[];
  onBack: () => void;
}): JSX.Element {
  const { t } = useTranslation(["achievements", "comparison"]);
  const locale = useLocale();
  const [tab, setTab] = useState<Tab>("server");
  const [board, setBoard] = useState<FederatedBoard | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [now] = useState(() => new Date());

  // Loaded up front: the connected board needs it, and the instance board links names from it.
  useEffect(() => {
    let alive = true;
    comparisonApi.leaderboard(null).then(
      (res) => alive && setBoard(buildFederatedBoard(res.rows, new Date())),
      (error: unknown) => {
        logger.error("achievements: connected board failed", error);
        if (alive) setFailure(String(t(`comparison:error.${comparisonFailureCode(error)}`)));
      }
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per mount
  }, []);

  // A person on this server who is also connected: their name opens the comparison.
  const localKeys = new Map(
    (board?.entries ?? [])
      .filter((e) => !e.isSelf && !e.host)
      .map((e) => [e.username, e.key] as const)
  );

  return (
    <>
      <button
        type="button"
        onClick={onBack}
        className="ts-back-link mb-3 inline-flex items-center gap-1.5 text-sm"
        style={{ color: "var(--ts-muted)" }}
      >
        <span aria-hidden>←</span>
        {t("achievements:title")}
      </button>
      <PageHeader title={t("achievements:leaderboard.title")} />
      <div className="mb-3">
        <Segmented<Tab>
          label={t("achievements:leaderboard.title")}
          value={tab}
          onChange={setTab}
          options={[
            { value: "server", label: t("achievements:leaderboard.tabServer") },
            { value: "connected", label: t("achievements:leaderboard.tabConnected") },
          ]}
        />
      </div>
      {tab === "connected" ? (
        failure ? (
          <p role="alert" data-testid="federated-failed" className="t-caption">
            {failure}
          </p>
        ) : board ? (
          <AchievementFederatedBoard board={board} now={now} />
        ) : (
          <p className="t-caption">{t("achievements:leaderboard.loading")}</p>
        )
      ) : entries.length === 0 ? (
        <div className="py-12 text-center">
          <h3 style={{ fontSize: 20, fontWeight: 700, color: "var(--ts-text-bright)" }}>
            {t("achievements:leaderboard.emptyTitle")}
          </h3>
          <p className="t-caption mt-1">{t("achievements:leaderboard.emptyMessage")}</p>
        </div>
      ) : (
        <ol
          className="divide-y divide-[var(--ts-border)] overflow-hidden"
          style={{
            background: "var(--ts-surface)",
            border: "1px solid var(--ts-border)",
            borderRadius: "var(--ts-radius-card)",
          }}
        >
          {entries.map((entry) => (
            <li key={entry.username} className="flex items-center gap-4 px-5 py-3">
              <span
                className="w-10 text-center text-lg font-bold"
                style={{
                  fontFamily: "var(--ts-font-mono)",
                  color: RANK_COLOR[entry.rank] ?? "var(--ts-muted)",
                }}
              >
                {entry.rank}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span style={{ fontSize: 15, fontWeight: 700, color: "var(--ts-text-bright)" }}>
                  {localKeys.get(entry.username) ? (
                    <Link
                      to={friendCompareHref(localKeys.get(entry.username) as string)}
                      data-testid="server-name"
                      className="underline-offset-2 hover:underline"
                    >
                      {entry.username}
                    </Link>
                  ) : (
                    entry.username
                  )}
                </span>
                <span className="t-caption">
                  {t("achievements:leaderboard.achievementCount", {
                    count: entry.achievementCount,
                  })}
                </span>
              </span>
              <span className="text-right" style={{ fontFamily: "var(--ts-font-mono)" }}>
                <span style={{ fontSize: 18, fontWeight: 700, color: "var(--ts-accent)" }}>
                  {entry.totalPoints.toLocaleString(locale)}
                </span>
                <span className="t-caption"> {t("achievements:leaderboard.points")}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
