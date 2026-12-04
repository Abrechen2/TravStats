import type { JSX } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../../hooks/useTranslation";
import { Card } from "../../ui/Card";
import { Icon, type IconName } from "../../ui/Icon";
import InlineError from "../../ui/InlineError";
import Pill from "../../ui/Pill";
import { profileDateTime } from "../../../lib/profileInstant";
import { sourceWikiUrl } from "../../../shared/sourcesBoard";
import { reasonLine, type CardId, type CardState, type SourceCard } from "./sourcesModel";

const STATE_COLOR: Readonly<Record<CardState, string>> = {
  ready: "var(--ts-good)",
  idle: "var(--ts-warn)",
  error: "var(--ts-bad)",
  unknown: "var(--ts-bad)",
  info: "var(--ts-muted)",
  demo: "var(--ts-muted)",
};

const ICON: Readonly<Record<CardId, IconName>> = {
  calendar: "calendar",
  mail: "mail",
  plugins: "link-2",
  travtrack: "map-pin",
  photos: "image",
  chains: "list",
  calendarRules: "sliders-horizontal",
  purposes: "layers",
  pluginEvidence: "check",
  mailClasses: "inbox",
  tripSuggestions: "route",
  placeVisits: "map",
  documents: "file-text",
  journeys: "train-front",
};

/**
 * One card of the board: what it is, its state as a pill, the one sentence that
 * says why (an error in the error colour, never hidden), the link to the
 * setting that changes it, the wiki, and — for a source — what it keeps here
 * and what leaves the server. The source's last stored read, when it has one.
 */
export default function SourceCardView({ card }: { card: SourceCard }): JSX.Element {
  const { t } = useTranslation(["sources", "readiness", "suggestionSources", "mailIntake"]);
  const title = t(`sources:card.${card.id}.title`);
  const line = reasonLine(card);
  const sentence = t(line.key, line.values);
  const failed = card.state === "error" || card.state === "unknown";
  const lastOk = profileDateTime(card.lastSuccessAt);
  const lastError = profileDateTime(card.lastErrorAt);
  const privacy = card.column === "sources" && card.state !== "demo";
  return (
    <Card
      data-testid={`source-card-${card.id}`}
      data-source-card={card.id}
      data-state={card.state}
      style={{ display: "flex", flexDirection: "column", gap: "var(--ts-space-sm)" }}
    >
      <div className="flex items-center" style={{ gap: "var(--ts-space-sm)" }}>
        <Icon name={ICON[card.id]} size={18} />
        <h3 className="t-body min-w-0 flex-1" style={{ fontWeight: 700, margin: 0 }}>
          {title}
        </h3>
        <a
          href={sourceWikiUrl(card.id)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t("sources:wiki", { title })}
          className="inline-flex items-center justify-center"
          style={{ color: "var(--ts-muted)", minWidth: 32, minHeight: 32 }}
        >
          <Icon name="info" size={16} />
        </a>
      </div>
      <div>
        <Pill color={STATE_COLOR[card.state]}>{t(`sources:state.${card.state}`)}</Pill>
      </div>
      {failed ? (
        <InlineError testId={`source-card-${card.id}-line`}>{sentence}</InlineError>
      ) : (
        <p className="t-caption" data-testid={`source-card-${card.id}-line`} style={{ margin: 0 }}>
          {sentence}
        </p>
      )}
      {(lastOk || lastError) && (
        <p
          className="t-caption"
          data-testid={`source-card-${card.id}-times`}
          style={{ margin: 0, color: "var(--ts-muted)" }}
        >
          {[
            lastOk ? t("sources:lastSuccess", { time: lastOk }) : null,
            lastError ? t("sources:lastError", { time: lastError }) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {privacy && (
        <p className="t-caption" style={{ margin: 0, color: "var(--ts-muted)" }}>
          <span style={{ fontWeight: 700 }}>{t("sources:privacyLabel")}</span>{" "}
          {t(`sources:privacy.${card.id}`)}
        </p>
      )}
      {card.fix && (
        <Link
          to={card.fix}
          className="t-caption underline"
          style={{
            color: "var(--ts-accent)",
            minHeight: 32,
            display: "inline-flex",
            alignItems: "center",
          }}
        >
          {t(card.state === "ready" || card.state === "info" ? "sources:open" : "sources:fix")}
        </Link>
      )}
    </Card>
  );
}
