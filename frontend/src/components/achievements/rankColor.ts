import { TIER_COLOR } from "./AchievementCard";

/** The first three ranks take the metal they are named after. */
export const RANK_COLOR: Record<number, string> = {
  1: TIER_COLOR.gold,
  2: TIER_COLOR.silver,
  3: TIER_COLOR.bronze,
};
