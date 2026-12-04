import { useState, type JSX } from "react";
import { useTranslation } from "../../../hooks/useTranslation";
import Button from "../../ui/Button";
import SetupStepper from "./SetupStepper";
import SourceCardView from "./SourceCard";
import { buildSourceCards, COLUMNS, type SourcesFacts } from "./sourcesModel";
import { useSourcesFacts } from "./useSourcesFacts";

/** The board itself, from facts already read: three columns, source → rule → outcome. */
export function SourcesBoard({
  facts,
  onSetup,
  onRefresh,
}: {
  facts: SourcesFacts;
  onSetup: () => void;
  /** Reads every status again — after a change in the calendar or plugin cards below. */
  onRefresh?: () => void;
}): JSX.Element {
  const { t } = useTranslation(["sources"]);
  const cards = buildSourceCards(facts);
  return (
    <div className="flex flex-col" style={{ gap: "var(--ts-space-lg)" }}>
      <div className="flex flex-wrap items-center" style={{ gap: "var(--ts-space-md)" }}>
        <p className="t-body min-w-0 flex-1" style={{ margin: 0 }}>
          {t("sources:intro")}
        </p>
        {onRefresh && <Button onClick={onRefresh}>{t("sources:refresh")}</Button>}
        <Button onClick={onSetup}>{t("sources:setup.open")}</Button>
      </div>
      <div
        className="grid grid-cols-1 lg:grid-cols-3"
        style={{ gap: "var(--ts-space-lg)", alignItems: "start" }}
      >
        {COLUMNS.map((column, index) => (
          <section
            key={column}
            aria-labelledby={`sources-col-${column}`}
            className="flex min-w-0 flex-col"
            style={{ gap: "var(--ts-space-md)" }}
          >
            <h2
              id={`sources-col-${column}`}
              className="t-caption"
              style={{ margin: 0, fontWeight: 700, textTransform: "uppercase" }}
            >
              {index > 0 && <span aria-hidden="true">→ </span>}
              {t(`sources:column.${column}`)}
            </h2>
            {cards
              .filter((c) => c.column === column)
              .map((c) => (
                <SourceCardView key={c.id} card={c} />
              ))}
          </section>
        ))}
      </div>
    </div>
  );
}

/** "Quellen & Automatik": the board plus the guided setup. */
export default function SourcesOverview(): JSX.Element {
  const { t } = useTranslation(["sources"]);
  const { facts, reload } = useSourcesFacts();
  const [setupOpen, setSetupOpen] = useState(false);
  if (!facts)
    return (
      <p className="t-caption" role="status" style={{ margin: 0 }}>
        {t("sources:loading")}
      </p>
    );
  return (
    <>
      <SourcesBoard facts={facts} onSetup={() => setSetupOpen(true)} onRefresh={reload} />
      <SetupStepper
        open={setupOpen}
        facts={facts}
        onClose={() => setSetupOpen(false)}
        onApplied={reload}
      />
    </>
  );
}
