import { useState, type JSX } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../hooks/useTranslation";
import { flightsApi } from "../../lib/api";
import { logger } from "../../lib/logger";
import type { Flight } from "../../types";
import { Button } from "../ui";
import { Icon } from "../ui/Icon";
import Toggletip from "../ui/Toggletip";

/**
 * "Zeit unbestätigt" (owner, 2026-12-13): the flight's clock time was never proven — the zone
 * completion wrote its best reading, or the flight still carries the unreliable legacy mark.
 * The list shows the badge with its one-line help; the detail page adds the way out.
 */

const isLegacy = (f: Flight): boolean =>
  f.depTimeSemantics === "LEGACY_FAKE_UTC" || f.arrTimeSemantics === "LEGACY_FAKE_UTC";

export function UnconfirmedTimeBadge({ flight }: { flight: Flight }): JSX.Element | null {
  const { t } = useTranslation(["flights"]);
  if (!flight.timeUnconfirmed) return null;
  return (
    <Toggletip
      content={t(
        isLegacy(flight)
          ? "flights:table.timeUnconfirmedLegacy"
          : "flights:table.timeUnconfirmedHelp"
      )}
      triggerClassName="text-[10px] font-semibold"
      triggerStyle={{ color: "var(--ts-warn)" }}
    >
      <span className="inline-flex items-center gap-1">
        <Icon name="triangle-alert" />
        {t("flights:table.timeUnconfirmed")}
      </span>
    </Toggletip>
  );
}

/** The detail page's note: confirm the time, or go to the inbox card that decides a legacy mark. */
export function UnconfirmedTimeNote({
  flight,
  onConfirmed,
}: {
  flight: Flight;
  onConfirmed: () => void;
}): JSX.Element | null {
  const { t } = useTranslation(["flights"]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!flight.timeUnconfirmed) return null;
  const confirm = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    try {
      await flightsApi.update(flight.id, { timeConfirmed: true });
      onConfirmed();
    } catch (err) {
      logger.warn("Confirming a flight's time failed:", err);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="note">
      <UnconfirmedTimeBadge flight={flight} />
      {isLegacy(flight) ? (
        <Link to="/pending-updates#zone-completion">{t("flights:table.timeUnconfirmed")}</Link>
      ) : (
        <Button disabled={busy} onClick={() => void confirm()}>
          {t("flights:table.confirmTime")}
        </Button>
      )}
      {failed && (
        <span role="alert" style={{ color: "var(--ts-warn)" }}>
          {t("flights:table.confirmTimeFailed")}
        </span>
      )}
    </div>
  );
}
