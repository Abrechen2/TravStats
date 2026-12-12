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

function ReadingRow({
  label,
  reading,
}: {
  label: string;
  reading: LegacyReading | null;
}): JSX.Element {
  const { t } = useTranslation(["pendingUpdates"]);
  return (
    <tr>
      <th scope="row" style={{ textAlign: "left", fontWeight: 600, paddingRight: 8 }}>
        {label}
      </th>
      {reading ? (
        <>
          <td style={{ paddingRight: 8 }}>{reading.dep ?? "–"}</td>
          <td style={{ paddingRight: 8 }}>{reading.arr ?? "–"}</td>
          <td>
            <Verdict reading={reading} />
          </td>
        </>
      ) : (
        <td colSpan={3}>{t("pendingUpdates:zoneCompletion.legacy.gap")}</td>
      )}
    </tr>
  );
}

export default function LegacyFlightEvidence({
  evidence,
}: {
  evidence: LegacyEvidence;
}): JSX.Element {
  const { t } = useTranslation(["pendingUpdates"]);
  const key = "pendingUpdates:zoneCompletion.legacy";
  return (
    <div className="t-caption" style={{ margin: "var(--ts-space-xs) 0" }}>
      <table>
        <caption style={{ textAlign: "left" }}>
          {t(`${key}.stored`, {
            dep: evidence.stored.dep ?? "–",
            arr: evidence.stored.arr ?? "–",
            zones: `${evidence.zones.dep} → ${evidence.zones.arr}`,
          })}
        </caption>
        <thead>
          <tr>
            <td />
            <th scope="col" style={{ textAlign: "left" }}>
              {t(`${key}.dep`)}
            </th>
            <th scope="col" style={{ textAlign: "left" }}>
              {t(`${key}.arr`)}
            </th>
            <th scope="col" style={{ textAlign: "left" }}>
              {t(`${key}.duration`)}
            </th>
          </tr>
        </thead>
        <tbody>
          <ReadingRow label={t(`${key}.asWall`)} reading={evidence.wall} />
          <ReadingRow label={t(`${key}.asUtc`)} reading={evidence.utc} />
        </tbody>
      </table>
      {evidence.km !== null && evidence.typicalHours && (
        <p>
          {t(`${key}.distance`, {
            km: evidence.km,
            min: evidence.typicalHours.min,
            max: evidence.typicalHours.max,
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
