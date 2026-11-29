import { useCallback, useEffect, useState, type JSX } from "react";

import { useTranslation } from "../../hooks/useTranslation";
import { logger } from "../../lib/logger";
import { formatDate } from "../../lib/format";
import { waitForJob } from "../../lib/api/jobs";
import {
  mailIntakeApi,
  type MailExcludedItem,
  type MailImportResult,
} from "../../lib/api/mailIntake";
import { classText, exclusionText } from "./mailIntakeCopy";

/**
 * Mails from booking senders that the classifier kept out of the proposals — a newsletter, a
 * review request, a Meldeschein, an unmatched change — each with its class and reason, so
 * nothing disappears silently. One tap gives "Doch importieren" or "Absender sperren".
 */
export default function MailExcludedList({ disabled }: { disabled: boolean }): JSX.Element {
  const { t } = useTranslation(["mailIntake"]);
  const [items, setItems] = useState<MailExcludedItem[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      setItems(await mailIntakeApi.excluded());
    } catch (err) {
      logger.error("Failed to load the excluded mails", err);
      console.warn("[mail excluded] load failed", err);
      setNotice({ ok: false, text: t("mailIntake:excluded.loadError") });
    }
  }, [t]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (item: MailExcludedItem, work: () => Promise<string>): Promise<void> => {
    setBusy(item.id);
    setNotice(null);
    try {
      setNotice({ ok: true, text: await work() });
    } catch (err) {
      logger.error("Excluded mail action failed", err);
      console.warn("[mail excluded] action failed", err);
      setNotice({ ok: false, text: t("mailIntake:excluded.actionError") });
    } finally {
      setBusy(null);
      await load();
    }
  };

  const importAnyway = (item: MailExcludedItem): Promise<void> =>
    act(item, async () => {
      const { jobId } = await mailIntakeApi.importExcluded(item);
      if (jobId) {
        const result = await waitForJob<MailImportResult>(jobId);
        if (result.failed > 0) throw new Error("import failed");
      }
      return t("mailIntake:excluded.imported");
    });

  const attach = (item: MailExcludedItem): Promise<void> =>
    act(item, async () => {
      await mailIntakeApi.acceptAttach(item.id);
      return t("mailIntake:excluded.attachedDone");
    });

  const block = (item: MailExcludedItem): Promise<void> =>
    act(item, async () => {
      const rule = await mailIntakeApi.blockSender(item);
      return t("mailIntake:excluded.blocked", { sender: rule.value });
    });

  const count = items?.length ?? 0;
  return (
    <section
      aria-labelledby="mail-excluded-title"
      className="flex flex-col gap-3"
      data-testid="mail-excluded"
    >
      <details open={count > 0 && count <= 5}>
        <summary id="mail-excluded-title" className="t-label-mono">
          {t("mailIntake:excluded.title", { count })}
        </summary>
        <p className="t-caption">{t("mailIntake:excluded.help")}</p>
        {notice && (
          <p
            role={notice.ok ? "status" : "alert"}
            style={notice.ok ? undefined : { color: "var(--ts-bad)" }}
          >
            {notice.text}
          </p>
        )}
        {items && count === 0 && <p className="t-caption">{t("mailIntake:excluded.empty")}</p>}
        {count > 0 && (
          <ul className="flex flex-col" style={{ gap: "var(--ts-space-md)" }}>
            {items!.map((item) => (
              <li
                key={`${item.kind}:${item.id}`}
                data-testid="mail-excluded-item"
                className="flex flex-wrap items-center justify-between"
                style={{
                  gap: "var(--ts-space-md)",
                  borderTop: "1px solid var(--ts-border)",
                  paddingTop: "var(--ts-space-md)",
                }}
              >
                <span className="flex flex-col" style={{ minWidth: 0, flex: "1 1 320px" }}>
                  <span style={{ color: "var(--ts-text)" }}>
                    {item.subject || t("mailIntake:inbox.noSubject")}
                  </span>
                  <span className="t-caption">
                    {[
                      item.from,
                      item.receivedAt ? formatDate(item.receivedAt) : null,
                      classText(t, item.mailClass),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <span className="t-caption">{exclusionText(t, item.reason)}</span>
                </span>
                <span className="flex flex-wrap gap-2">
                  {item.attachTo && (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={disabled || busy !== null}
                      onClick={() => void attach(item)}
                    >
                      {t("mailIntake:excluded.attach")}
                    </button>
                  )}
                  <button
                    type="button"
                    className={item.attachTo ? "btn-secondary" : "btn-primary"}
                    disabled={disabled || busy !== null}
                    onClick={() => void importAnyway(item)}
                  >
                    {t("mailIntake:excluded.import")}
                  </button>
                  {item.from && item.reason !== "sender_denied" && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={disabled || busy !== null}
                      onClick={() => void block(item)}
                    >
                      {t("mailIntake:excluded.block")}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}
