import type { JSX } from "react";
import { useTranslation } from "../../../hooks/useTranslation";
import { Icon } from "../../../components/ui/Icon";
import { LEGEND_SYMBOLS, legendIcon } from "./trackMapSymbols";

/**
 * What the Track map's symbols mean (owner, 2026-11-29). Each row shows the very drawing the map
 * uses; a list's place carries the list's own icon, so its row names that instead of one picture.
 */
export default function TrackSymbolLegend(): JSX.Element {
  const { t } = useTranslation(["track"]);
  return (
    <details className="flex flex-col gap-1" data-testid="track-symbol-legend">
      <summary className="t-card-title cursor-pointer">{t("track:map.symbols.title")}</summary>
      <ul className="mt-1 flex flex-col gap-1">
        {LEGEND_SYMBOLS.map((symbol) => (
          <li key={symbol} className="flex items-center gap-2 t-caption">
            {symbol === "list" ? (
              // A stand-in: each list draws its own chosen icon.
              <span aria-hidden className="inline-flex w-5 justify-center">
                <Icon name="list" size={18} />
              </span>
            ) : (
              <img src={legendIcon(symbol)} alt="" width={20} height={20} aria-hidden />
            )}
            <span>{t(`track:map.symbols.${symbol}`)}</span>
          </li>
        ))}
        {(["startHome", "finishHome"] as const).map((key) => (
          <li key={key} className="flex items-center gap-2 t-caption">
            <img src={legendIcon("home")} alt="" width={20} height={20} aria-hidden />
            <span>{t(`track:map.symbols.${key}`)}</span>
          </li>
        ))}
        <li className="flex items-center gap-2 t-caption">
          <span
            aria-hidden
            className="inline-block rounded-full"
            style={{
              width: 14,
              height: 14,
              margin: "0 3px",
              border: "3px solid rgb(94, 194, 178)",
              background: "var(--ts-surface)",
            }}
          />
          <span>{t("track:map.symbols.stop")}</span>
        </li>
      </ul>
    </details>
  );
}
