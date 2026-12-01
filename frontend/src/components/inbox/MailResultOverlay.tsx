import { useEffect, useState, type JSX, type ReactNode } from "react";
import { isAxiosError } from "axios";

import { useTranslation } from "../../hooks/useTranslation";
import { logger } from "../../lib/logger";
import {
  mailImportResultsApi,
  type MailImportResult,
  type MailResultMail,
} from "../../lib/api/mailImportResults";
import Dialog from "../ui/Dialog";

/** The first value under one of `keys`, searched in the payload and its first array members. */
/** The dialog takes nearly the whole window: the booking mail is wide and must not be cut. */
export const OVERLAY_MAX_WIDTH = "min(1400px, 96vw)";
/** About 68% mail, 32% read fields; the fields column wraps below the mail on a narrow window. */
export const OVERLAY_COLUMNS = "minmax(0, 2.1fr) minmax(min(100%, 280px), 1fr)";
const MAIL_FRAME_HEIGHT = "min(78vh, 900px)";

function pick(payload: unknown, keys: string[]): string | null {
  const queue: unknown[] = [payload];
  for (let i = 0; i < queue.length && i < 20; i += 1) {
    const node = queue[i];
    if (Array.isArray(node)) queue.push(node[0]);
    else if (node && typeof node === "object") {
      const record = node as Record<string, unknown>;
      for (const key of keys) {
        const value = record[key];
        if (typeof value === "string" || typeof value === "number") return String(value);
      }
      queue.push(...Object.values(record).filter((v) => v && typeof v === "object"));
    }
  }
  return null;
}

function priceOf(payload: unknown): string | null {
  const amount = pick(payload, ["totalPrice", "price", "total", "amount", "cost"]);
  if (!amount) return null;
  const currency = pick(payload, ["currency", "priceCurrency"]);
  return currency ? `${amount} ${currency}` : amount;
}

interface Props {
  item: MailImportResult;
  /** The same buttons as the row. */
  actions: ReactNode;
  onClose: () => void;
}

/** Original mail left (top on narrow screens), what the server read right, actions below. */
export default function MailResultOverlay({ item, actions, onClose }: Props): JSX.Element {
  const { t } = useTranslation(["mailIntake", "common"]);
  const [mail, setMail] = useState<MailResultMail | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    mailImportResultsApi
      .mail(item.resultId)
      .then((m) => live && setMail(m))
      .catch((error: unknown) => {
        logger.warn("Failed to load the mail of an import result:", error);
        const code = isAxiosError(error)
          ? (error.response?.data as { code?: string } | undefined)?.code
          : null;
        if (live) {
          setFailure(
            t(
              code === "MAIL_DOCUMENT_GONE"
                ? "mailIntake:results.overlay.mailGone"
                : "mailIntake:results.overlay.mailFailed"
            )
          );
        }
      });
    return () => {
      live = false;
    };
  }, [item.resultId, t]);

  const o = (key: string) => t(`mailIntake:results.overlay.${key}`);
  const facts: Array<[string, string | null]> = [
    [o("fields.kind"), item.kind],
    [o("fields.provider"), item.provider],
    [o("fields.start"), item.startDate],
    [o("fields.end"), item.endDate],
    [o("fields.label"), item.label],
    [o("fields.reference"), item.bookingReference],
    [o("fields.price"), priceOf(item.payload)],
  ];
  const entryLabel = (e: { type: string; label?: string | null }) => e.label ?? e.type;

  return (
    <Dialog
      open
      onClose={onClose}
      title={item.subject ?? o("noSubject")}
      dismissLabel={t("common:buttons.close")}
      maxWidth={OVERLAY_MAX_WIDTH}
    >
      <div
        style={{
          display: "grid",
          gap: "var(--ts-space-lg)",
          gridTemplateColumns: OVERLAY_COLUMNS,
        }}
      >
        <section
          aria-label={t("mailIntake:results.overlay.mail")}
          className="flex flex-col"
          style={{ minWidth: 0 }}
        >
          <h4 style={{ fontWeight: 700 }}>{o("mail")}</h4>
          <dl className="t-caption">
            <dt>{o("subject")}</dt>
            <dd>{mail?.subject ?? item.subject ?? o("noSubject")}</dd>
            <dt>{o("from")}</dt>
            <dd>{mail?.from ?? item.from}</dd>
            <dt>{o("date")}</dt>
            <dd>{mail?.date ?? item.receivedAt}</dd>
          </dl>
          {failure && (
            <p role="alert" style={{ color: "var(--ts-bad)" }}>
              {failure}
            </p>
          )}
          {!mail && !failure && <p className="t-caption">{o("loading")}</p>}
          {mail?.html ? (
            // Sanitised by the server and still fenced in: no scripts, no same-origin, no network.
            <iframe
              title={o("mail")}
              sandbox=""
              srcDoc={mail.html}
              style={{
                width: "100%",
                height: MAIL_FRAME_HEIGHT,
                border: "1px solid var(--ts-border)",
              }}
            />
          ) : (
            mail && (
              <pre
                data-testid="mail-text"
                style={{ whiteSpace: "pre-wrap", maxHeight: MAIL_FRAME_HEIGHT, overflow: "auto" }}
              >
                {mail.text}
              </pre>
            )
          )}
        </section>
        <section
          aria-label={t("mailIntake:results.overlay.read")}
          className="flex flex-col"
          style={{ minWidth: 0 }}
        >
          <h4 style={{ fontWeight: 700 }}>{o("read")}</h4>
          <strong>{t(`mailIntake:results.states.${item.state}`)}</strong>
          <dl className="t-caption">
            {facts
              .filter(([, value]) => !!value)
              .map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
          </dl>
          {item.change?.summary && <p className="t-caption">{item.change.summary}</p>}
          {item.error && (
            <p role="alert" style={{ color: "var(--ts-bad)" }}>
              {t(`mailIntake:reasons.${item.error.code}`, { defaultValue: item.error.code })}
            </p>
          )}
          {item.existingEntry && (
            <p className="t-caption">
              {o("matched")}: {entryLabel(item.existingEntry)}
            </p>
          )}
          {item.candidates.length > 0 && (
            <>
              <h5 style={{ fontWeight: 700 }}>{o("candidates")}</h5>
              <ul className="t-caption">
                {item.candidates.map((c) => (
                  <li key={c.id}>
                    {entryLabel(c)} – {c.reason}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="flex flex-wrap gap-2" style={{ marginTop: "var(--ts-space-md)" }}>
            {actions}
          </div>
        </section>
      </div>
    </Dialog>
  );
}
