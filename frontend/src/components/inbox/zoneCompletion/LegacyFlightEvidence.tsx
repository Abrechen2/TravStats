import { localStamp } from "./rowText";
import { useTranslation } from "../../../hooks/useTranslation";
import type { LegacyEvidence, LegacyReading } from "../../../lib/api/zoneCompletion";
import { Icon } from "../../ui/Icon";

/**
 * The two readings of a legacy-tagged flight's stored value side by side (owner, 2026-12-12):
 * the local departure and arrival each reading gives, the flight time against what the distance
 * allows, and the original documents filed on the flight. The account decides; the card only
 * shows the evidence.
 */

function Verdict({ reading }: { reading: LegacyReading }): JSX.Element {
  const { t } = useTranslation(["pendingUpdates"]);
  if (reading.hours === null || reading.plausible === null) {
    return <span>{t("pendingUpdates:zoneCompletion.legacy.noCheck")}</span>;
  }
  const ok = reading.plausible;
  return (
    <span
      className="inline-flex items-center gap-1"
      style={{ color: ok ? undefined : "var(--ts-warn)" }}
    >
      <Icon name={ok ? "check" : "triangle-alert"} />
      {t(`pendingUpdates:zoneCompletion.legacy.${ok ? "fits" : "doesNotFit"}`, {
        hours: reading.hours,
      })}
    </span>
  );
}

// A two-row comparison, drawn as an ARIA table: it is not a list of records, so ui/Table does not fit.
const CELL = { display: "table-cell", paddingRight: 8, textAlign: "left" } as const;
const ROW = { display: "table-row" } as const;

function ReadingRow({
  label,
  reading,
  reversed,
}: {
  label: string;
  reading: LegacyReading | null;
  reversed?: boolean;
}): JSX.Element {
  const { t } = useTranslation(["pendingUpdates"]);
  return (
    <div role="row" style={ROW}>
      <div role="rowheader" style={{ ...CELL, fontWeight: 600 }}>
        {label}
      </div>
      {reading ? (
        <>
          <div role="cell" style={CELL}>
            {localStamp(reading.dep)}
          </div>
          <div role="cell" style={CELL}>
            {localStamp(reading.arr)}
          </div>
          <div role="cell" style={CELL}>
            <Verdict reading={reading} />
          </div>
        </>
      ) : (
        <div role="cell" style={{ ...CELL, display: "table-cell" }}>
          {t(
            reversed
              ? "pendingUpdates:zoneCompletion.legacy.reversed"
              : "pendingUpdates:zoneCompletion.legacy.gap"
          )}
        </div>
      )}
    </div>
  );
}

export default function LegacyFlightEvidence({
  evidence,
}: {
  evidence: LegacyEvidence;
}): JSX.Element {
  const { t } = useTranslation(["pendingUpdates"]);
  const key = "pendingUpdates:zoneCompletion.legacy";
  if (!evidence.utc || !evidence.stored || !evidence.zones) return <></>;
  return (
    <div className="t-caption" style={{ margin: "var(--ts-space-xs) 0" }}>
      <p style={{ margin: 0 }}>
        {t(`${key}.stored`, {
          dep: localStamp(evidence.stored.dep),
          arr: localStamp(evidence.stored.arr),
          zones: `${evidence.zones.dep} → ${evidence.zones.arr}`,
        })}
      </p>
      <div role="table" style={{ display: "table" }}>
        <div role="rowgroup" style={{ display: "table-header-group" }}>
          <div role="row" style={ROW}>
            <div role="columnheader" style={CELL} />
            {(["dep", "arr", "duration"] as const).map((col) => (
              <div key={col} role="columnheader" style={CELL}>
                {t(`${key}.${col}`)}
              </div>
            ))}
          </div>
        </div>
        <div role="rowgroup" style={{ display: "table-row-group" }}>
          <ReadingRow
            label={t(`${key}.asWall`)}
            reading={evidence.wall ?? null}
            reversed={evidence.basis === "reversed"}
          />
          <ReadingRow label={t(`${key}.asUtc`)} reading={evidence.utc} />
        </div>
      </div>
      {evidence.km != null && evidence.typicalHours && (
        <p>
          {t(`${key}.distance`, {
            km: evidence.km,
            min: evidence.typicalHours.min,
            max: evidence.typicalHours.max,
          })}
        </p>
      )}
      {evidence.wallAmbiguous && (
        <p className="flex items-center gap-1" style={{ color: "var(--ts-warn)" }}>
          <Icon name="triangle-alert" />
          {t(`${key}.ambiguous`)}
        </p>
      )}
      {evidence.documentClocks && evidence.documentClocks.length > 0 && (
        <p
          className="flex items-center gap-1"
          style={{ color: evidence.documentsContradict ? "var(--ts-warn)" : undefined }}
        >
          <Icon name={evidence.documentsContradict ? "triangle-alert" : "check"} />
          {t(`${key}.${evidence.documentsContradict ? "documentContradicts" : "documentClocks"}`, {
            clocks: evidence.documentClocks.join(", "),
          })}
        </p>
      )}
      {evidence.documents.length > 0 ? (
        <ul>
          {evidence.documents.map((doc) => (
            <li key={doc.id} className="flex items-center gap-1">
              <Icon name="file-text" />
              <a href={doc.url} target="_blank" rel="noreferrer">
                {doc.name ?? t(`${key}.document`)}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p>{t(`${key}.noDocument`)}</p>
      )}
    </div>
  );
}
