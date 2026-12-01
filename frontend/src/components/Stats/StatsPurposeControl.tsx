import { useSearchParams } from "react-router-dom";
import { useTranslation } from "../../hooks/useTranslation";
import { isPurpose } from "../../shared/purpose";

export default function StatsPurposeControl(): JSX.Element {
  const { t } = useTranslation(["stats"]);
  const [params, setParams] = useSearchParams();
  const value = params.get("purpose");
  const selected = isPurpose(value) ? value : "all";
  return (
    <div className="mb-4">
      <div
        role="group"
        aria-label={t("stats:purpose.label")}
        className="inline-flex rounded-lg border p-1"
      >
        {(["all", "business", "private"] as const).map((purpose) => (
          <button
            key={purpose}
            type="button"
            aria-pressed={selected === purpose}
            className={`rounded-md px-4 py-2 text-sm ${selected === purpose ? "bg-primary-600 text-white" : ""}`}
            onClick={() =>
              setParams((previous) => {
                const next = new URLSearchParams(previous);
                if (purpose === "all") next.delete("purpose");
                else next.set("purpose", purpose);
                return next;
              })
            }
          >
            {t(`stats:purpose.${purpose}`)}
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-[var(--text-muted)]">{t("stats:purpose.hint")}</p>
    </div>
  );
}
