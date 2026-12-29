import { useTranslation } from "../../../hooks/useTranslation";
import type { ZoneCardRow, ZoneCompletionCard } from "../../../lib/api/zoneCompletion";
import { Icon, type IconName } from "../../ui/Icon";
import InfoLine from "../../ui/InfoLine";
import LegacyFlightEvidence from "./LegacyFlightEvidence";
import { legacyOf, localStamp, routeText, shownDeparture } from "./rowText";
import ZoneChoiceRow from "./ZoneChoiceRow";

/**
 * The entries the zone completion does not decide, one by one (owner, 2026-12-12): a border or
 * catalogue conflict with its candidate zones, a typed time in a spring-forward gap with
 * "earlier" / "later", and the "Altmarke-Flüge" with both readings of their stored value. Picks
 * travel with the card's confirmation; an entry without a pick stays as it is.
 */

const ICONS: Record<string, IconName> = {
  legacy_fake_utc: "plane",
  border_conflict: "map-pin",
  dst_gap: "clock",
};
/** Sections offered for picks, in the order the card shows them. */
const ORDER = ["legacy_fake_utc", "border_conflict", "dst_gap"];

const rank = (key: string): number => (ORDER.includes(key) ? ORDER.indexOf(key) : ORDER.length);

/** Whether a row belongs to the pick view: it offers answers, or it was written with one. */
export const isChoiceRow = (r: ZoneCardRow): boolean =>
  r.options.length > 0 || r.zoneSource === "chosen";

interface Props {
  card: ZoneCompletionCard;
  open: boolean;
  picks: Record<string, string>;
  onPick: (rowId: string, key: string) => void;
}

export default function ZoneChoiceSections({ card, open, picks, onPick }: Props): JSX.Element {
  const { t } = useTranslation(["pendingUpdates"]);
  const keys = Object.keys(card.sections)
    .filter((k) => card.sections[k].rows.some(isChoiceRow))
    .sort((a, b) => rank(a) - rank(b));
  const base = "pendingUpdates:zoneCompletion.choiceSections";
  return (
    <>
      {keys.map((key) => {
        const rows = card.sections[key].rows.filter(isChoiceRow);
        const title = t(`${base}.${key}.title`, {
          defaultValue: t(`pendingUpdates:zoneCompletion.sections.${key}`, { defaultValue: key }),
        });
        return (
          <section
            key={key}
            style={{ marginTop: "var(--ts-space-md)" }}
            aria-labelledby={`zone-choice-title-${key}`}
            data-testid={`zone-choice-section-${key}`}
          >
            <h4
              id={`zone-choice-title-${key}`}
              className="flex items-center gap-2 text-sm"
              style={{ fontWeight: 700 }}
            >
              <Icon name={ICONS[key] ?? "list"} />
              {title} (
              {rows.length < card.sections[key].count
                ? t(`${base}.partial`, { shown: rows.length, count: card.sections[key].count })
                : rows.length}
              )
            </h4>
            <InfoLine
              text={t(`${base}.${key}.help`, { defaultValue: t(`${base}.default.help`) })}
              more={t(`${base}.${key}.helpMore`, { defaultValue: t(`${base}.default.helpMore`) })}
              subject={title}
            />
            {!open && <p className="t-caption">{t(`${base}.closed`)}</p>}
            {rows.map((r) => {
              const legacy = legacyOf(r);
              const legend = legacy
                ? routeText(legacy.route)
                : [
                    t(`pendingUpdates:zoneCompletion.domains.${r.domain}`),
                    r.sample?.before ? localStamp(r.sample.before) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ");
              const choice = (
                <ZoneChoiceRow
                  key={r.id}
                  row={r}
                  open={open}
                  value={picks[r.id]}
                  onPick={onPick}
                  showZone={key === "border_conflict"}
                  legend={legend}
                >
                  {legacy && <LegacyFlightEvidence evidence={legacy} />}
                </ZoneChoiceRow>
              );
              if (!legacy) return choice;
              // A legacy flight is one line with its reason; the readings open on demand.
              return (
                <details
                  key={r.id}
                  style={{ marginTop: "var(--ts-space-xs)" }}
                  data-testid={`zone-legacy-${r.rowId}`}
                >
                  <summary className="text-sm">
                    {legend} · {shownDeparture(legacy, r.sample?.before ?? null)}
                    {" — "}
                    <span className="t-caption">
                      {t(`${base}.legacy_fake_utc.basis.${legacy.basis ?? "kept"}`)}
                    </span>
                  </summary>
                  {choice}
                </details>
              );
            })}
          </section>
        );
      })}
    </>
  );
}
