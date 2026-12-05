import type { JSX } from "react";
import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
import { useTranslation } from "../../hooks/useTranslation";
import type { FeatureNoticeId } from "../../lib/api/featureNotices";

/**
 * The one-time notice in front of a data feature: what it reads, where that is
 * stored and what leaves the server. A UX step; the server-side gates and the
 * use confirmations (`ServiceUseConfirmDialog`) stay what decides.
 */
export default function FeatureNoticeDialog({
  id,
  vars,
  confirmLabelKey,
  busy,
  failed,
  onConfirm,
  onCancel,
}: {
  id: FeatureNoticeId;
  vars?: { host?: string; service?: string };
  /** "confirm" when the notice stands in front of a switch-on, "confirmOpen" when it only informs. */
  confirmLabelKey: "confirm" | "confirmOpen";
  busy: boolean;
  failed: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): JSX.Element {
  const { t } = useTranslation(["externalServices", "common"]);
  return (
    <Dialog
      open
      onClose={onCancel}
      title={t(`externalServices:featureNotice.titles.${id}`)}
      maxWidth={520}
      dismissLabel={t("externalServices:featureNotice.cancel")}
      closeLabel={t("common:buttons.close")}
      busy={busy}
      action={
        <Button
          variant="primary"
          onClick={onConfirm}
          disabled={busy}
          data-testid="feature-notice-confirm"
        >
          {t(`externalServices:featureNotice.${confirmLabelKey}`)}
        </Button>
      }
    >
      <p className="t-body" data-testid="feature-notice-text">
        {t(`externalServices:featureNotice.texts.${id}`, vars ?? {})}
      </p>
      {failed && (
        <p className="t-caption" role="alert" data-testid="feature-notice-failed">
          {t("externalServices:featureNotice.saveFailed")}
        </p>
      )}
    </Dialog>
  );
}
