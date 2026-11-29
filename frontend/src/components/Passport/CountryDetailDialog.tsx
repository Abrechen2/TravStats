import { Dialog, token } from "../ui";
import { useTranslation } from "../../hooks/useTranslation";
import { FlagImg } from "../../lib/countryFlag";
import { formatDayLabel } from "../../lib/format";
import CountryProvenance from "./CountryProvenance";
import { EvidenceBadge } from "./PassportCountryCards";
import { countryName } from "./countryName";
import type { CountryView } from "./passportView";
import type { PassportCountry } from "../../types/passport";

/**
 * A country's details, opened from the map or a card: the figures, the
 * records behind it (`CountryProvenance`, each linking to the record that
 * edits it) and the correction. A track country still to review has no record
 * yet; it says so and points at the review list.
 */
export default function CountryDetailDialog({
  view,
  locale,
  onClose,
  onCorrect,
}: {
  view: CountryView | null;
  locale: string;
  onClose: () => void;
  onCorrect: (row: PassportCountry) => void;
}): JSX.Element | null {
  const { t } = useTranslation(["passport"]);
  if (!view) return null;
  const date = (d: string | null) =>
    d ? formatDayLabel(d, { day: "numeric", month: "long", year: "numeric" }, locale) : "—";
  const facts: Array<[string, string | number]> = [
    [t("passport:cards.days"), view.days],
    [t("passport:cards.trips"), view.trips ?? "—"],
    [t("passport:cards.places"), view.places ?? "—"],
    [t("passport:detail.first"), date(view.firstDate)],
    [t("passport:detail.last"), date(view.lastDate)],
  ];
  const row = view.row;
  return (
    <Dialog
      open
      onClose={onClose}
      maxWidth={640}
      testId="passport-country-detail"
      title={
        <span className="flex items-center gap-3">
          <FlagImg country={view.code} height={20} />
          {countryName(view.code, locale)}
        </span>
      }
      footer={
        row
          ? (requestClose): JSX.Element => (
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  className="min-h-[44px] px-4 rounded-lg border text-sm font-semibold"
                  style={{ borderColor: token("border-button") }}
                  onClick={(): void => {
                    requestClose();
                    onCorrect(row);
                  }}
                >
                  {t("passport:overrides.correct")}
                </button>
              </div>
            )
          : undefined
      }
    >
      <div className="flex items-center gap-2 mb-4">
        <EvidenceBadge view={view} />
        <span className="text-xs" style={{ color: token("muted") }}>
          {view.kinds.map((k) => t(`passport:kinds.${k}`)).join(" · ")}
        </span>
      </div>
      <dl className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-5">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[11px]" style={{ color: token("muted") }}>
              {label}
            </dt>
            <dd className="text-sm font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {row ? (
        <CountryProvenance code={row.code} override={row.override ?? null} />
      ) : (
        <p className="text-sm" style={{ color: token("muted") }}>
          {t("passport:detail.reviewOnly")}
        </p>
      )}
    </Dialog>
  );
}
