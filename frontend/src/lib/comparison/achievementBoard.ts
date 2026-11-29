/**
 * The connected-servers achievements board, built from the rows `/comparison/leaderboard` already
 * returns. A person is listed only when the snapshot carries both achievement totals, which the
 * sender builds only under a consent that includes the `achievements` group; everybody else is
 * counted, never named.
 */
import type { LeaderboardRow } from "./types";

/** A snapshot older than this shows its age beside the name. */
export const STALE_AFTER_MS = 60 * 60 * 1000;

export interface BoardEntry {
  key: string;
  isSelf: boolean;
  name: string;
  username: string;
  /** The other server's host, or null for a person on this server. */
  host: string | null;
  unlocked: number;
  points: number;
  rank: number;
  /** The snapshot's time, set only when it is older than STALE_AFTER_MS. */
  staleSince: string | null;
  /** Both sides sent a badge catalogue and the two differ: the points are not strictly like for like. */
  otherCatalogue: boolean;
}

export interface FederatedBoard {
  entries: BoardEntry[];
  /** Connected people whose snapshot carries no achievement totals: not shared, or an older server. */
  notSharing: number;
  /** Connected people whose server did not answer. */
  unreachable: number;
}

function hostOf(origin: string | null): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function buildFederatedBoard(rows: readonly LeaderboardRow[], now: Date): FederatedBoard {
  const ownCatalogue = rows.find((r) => r.person.kind === "self")?.achievements?.catalogue;
  const entries: Omit<BoardEntry, "rank">[] = [];
  let notSharing = 0;
  let unreachable = 0;
  for (const row of rows) {
    const isSelf = row.person.kind === "self";
    if (row.status === "unreachable") {
      unreachable += 1;
      continue;
    }
    const metrics = row.snapshot?.metrics;
    const unlocked = metrics?.achievementsUnlocked;
    const points = metrics?.achievementPoints;
    if (row.status !== "ok" || !isCount(unlocked) || !isCount(points)) {
      if (!isSelf) notSharing += 1;
      continue;
    }
    const age = now.getTime() - new Date(row.snapshot?.asOf ?? "").getTime();
    entries.push({
      key: row.person.key,
      isSelf,
      name: row.person.displayName || row.person.username,
      username: row.person.username,
      host: hostOf(row.person.origin),
      unlocked,
      points,
      otherCatalogue:
        !isSelf &&
        !!ownCatalogue &&
        !!row.achievements?.catalogue &&
        row.achievements.catalogue !== ownCatalogue,
      staleSince: !isSelf && age > STALE_AFTER_MS ? (row.snapshot?.asOf ?? null) : null,
    });
  }
  entries.sort(
    (a, b) => b.points - a.points || b.unlocked - a.unlocked || a.name.localeCompare(b.name, "en")
  );
  // A tie shares its rank (1, 1, 3), as on the instance board.
  const ranked = entries.map((e) => ({
    ...e,
    rank: entries.findIndex((o) => o.points === e.points) + 1,
  }));
  return { entries: ranked, notSharing, unreachable };
}
