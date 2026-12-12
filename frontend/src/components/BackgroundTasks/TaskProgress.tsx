import type { JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import type { BackgroundTaskState } from "../../lib/api/backgroundTasks";
import { alpha } from "../ui/tokens";
import { etaPart, percentOf } from "./model";

/** "noch ca. 3 Std." — null while the remaining time cannot be told. */
export function useEtaText(etaSeconds: number | null): string | null {
  const { t } = useTranslation(["backgroundTasks"]);
  const part = etaPart(etaSeconds);
  if (!part) return null;
  const value =
    part.unit === "lessThanMinute"
      ? t("backgroundTasks:eta.lessThanMinute")
      : t(`backgroundTasks:eta.${part.unit}`, { count: part.count });
  return t("backgroundTasks:eta.remaining", { value });
}

/**
 * The bar and its two lines — "Schritt 3 von 40 · 7 %" and "noch ca. 2 Std." — for a running
 * task that counts its work. A running task that does not count shows no bar and no invented one.
 */
export default function TaskProgress({ task }: { task: BackgroundTaskState }): JSX.Element | null {
  const { t } = useTranslation(["backgroundTasks"]);
  const eta = useEtaText(task.etaSeconds);
  const percent = percentOf(task);
  if (!task.progress || percent === null) return eta ? <p className="t-caption">{eta}</p> : null;
  return (
    <div className="flex flex-col" style={{ gap: "var(--ts-space-xs)" }}>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label={t(`backgroundTasks:${task.titleKey}`)}
        style={{
          height: 4,
          borderRadius: "var(--ts-radius-pill)",
          background: alpha("var(--ts-accent)", 12),
          overflow: "hidden",
        }}
      >
        <div style={{ width: `${percent}%`, height: "100%", background: "var(--ts-accent)" }} />
      </div>
      <p className="t-caption flex flex-wrap" style={{ margin: 0, gap: "var(--ts-space-sm)" }}>
        <span>
          {t("backgroundTasks:progress", {
            done: task.progress.done,
            total: task.progress.total,
            percent,
          })}
        </span>
        {eta ? <span>{eta}</span> : null}
      </p>
    </div>
  );
}
