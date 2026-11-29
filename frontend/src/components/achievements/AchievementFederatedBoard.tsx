import type { JSX } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../hooks/useTranslation";
import { useLocale } from "../../hooks/useLocale";
import { relativeTimeFromNow } from "../inbox/relativeTime";
import type { FederatedBoard } from "../../lib/comparison/achievementBoard";
import { RANK_COLOR } from "./rankColor";

/** The friends page opens on this person (`FriendsPage` reads `?person=`). */
export const friendCompareHref = (key: string): string =>
  `/freunde?person=${encodeURIComponent(key)}`;

/**
 * "Verbundene Server": the reader plus everyone connected who shares achievements, each with the
 * server they live on. A name opens the friends comparison for that person.
 */
export default function AchievementFederatedBoard({
  board,
  now,
}: {
  board: FederatedBoard;
  now: Date;
}): JSX.Element {
  const { t } = useTranslation(["achievements"]);
  const locale = useLocale();
  const thisServer = String(t("achievements:leaderboard.thisServer"));
  const label = (e: { name: string; host: string | null }): string =>
    `${e.name} · ${e.host ?? thisServer}`;

  return (
    <>
      {board.entries.length === 0 ? (
        <p className="t-caption py-8 text-center">{t("achievements:leaderboard.federatedEmpty")}</p>
      ) : (
        <ol
          data-testid="federated-board"
          className="divide-y divide-[var(--ts-border)] overflow-hidden"
          style={{
            background: "var(--ts-surface)",
            border: "1px solid var(--ts-border)",
            borderRadius: "var(--ts-radius-card)",
          }}
        >
          {board.entries.map((e) => (
            <li key={e.key} className="flex items-center gap-4 px-5 py-3">
              <span
                className="w-10 text-center text-lg font-bold"
                style={{
                  fontFamily: "var(--ts-font-mono)",
                  color: RANK_COLOR[e.rank] ?? "var(--ts-muted)",
                }}
              >
                {e.rank}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                {e.isSelf ? (
                  <span style={{ fontSize: 15, fontWeight: 700, color: "var(--ts-text-bright)" }}>
                    {label(e)}
                  </span>
                ) : (
                  <Link
                    to={friendCompareHref(e.key)}
                    data-testid="federated-name"
                    style={{ fontSize: 15, fontWeight: 700, color: "var(--ts-text-bright)" }}
                    className="min-h-[44px] py-2 underline-offset-2 hover:underline"
                  >
                    {label(e)}
                  </Link>
                )}
                <span className="t-caption">
                  {t("achievements:leaderboard.achievementCount", { count: e.unlocked })}
                  {e.otherCatalogue && (
                    <span data-testid="federated-catalogue">
                      {" · "}
                      {t("achievements:leaderboard.otherCatalogue")}
                    </span>
                  )}
                  {e.staleSince && (
                    <span data-testid="federated-age">
                      {" · "}
                      {t("achievements:leaderboard.asOf", {
                        age: relativeTimeFromNow(e.staleSince, locale, now),
                      })}
                    </span>
                  )}
                </span>
              </span>
              <span className="text-right" style={{ fontFamily: "var(--ts-font-mono)" }}>
                <span style={{ fontSize: 18, fontWeight: 700, color: "var(--ts-accent)" }}>
                  {e.points.toLocaleString(locale)}
                </span>
                <span className="t-caption"> {t("achievements:leaderboard.points")}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      {board.notSharing > 0 && (
        <p className="t-caption mt-3" data-testid="federated-hint">
          {t("achievements:leaderboard.notSharing", { count: board.notSharing })}
        </p>
      )}
      {board.unreachable > 0 && (
        <p className="t-caption mt-1" data-testid="federated-unreachable">
          {t("achievements:leaderboard.unreachable", { count: board.unreachable })}
        </p>
      )}
    </>
  );
}
