import { useEffect, useState, type JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { dawarichStaysApi, type CustomerHit } from "../../lib/api/dawarichStays";
import { logger } from "../../lib/logger";

const DEBOUNCE_MS = 300;

type State =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "done"; hits: CustomerHit[]; truncated: boolean };

/**
 * "Kunde wählen" (owner 2026-12-09): the owner names a stay himself and picks the customer from
 * what the server already holds — plugin places, calendar events, mail. Read-only: a choice only
 * fills the review form, and nothing is sent to a plugin, a calendar or a mailbox.
 */
export default function CustomerPicker({
  stayId,
  disabled,
  onPick,
  onNone,
  onFreeText,
}: {
  stayId: string;
  disabled: boolean;
  onPick: (hit: CustomerHit) => void;
  onNone: () => void;
  onFreeText: (text: string) => void;
}): JSX.Element {
  const { t } = useTranslation(["trips"]);
  const text = (key: string, values?: Record<string, unknown>) =>
    t(`trips:dawarichStays.customer.${key}`, values);
  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [q, setQ] = useState("");
  const [state, setState] = useState<State>({ phase: "loading" });

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setState({ phase: "loading" });
    const timer = setTimeout(
      () => {
        dawarichStaysApi
          .searchCustomers({ stayId, ...(q.trim() ? { q: q.trim() } : {}) }, controller.signal)
          .then((r) => setState({ phase: "done", hits: r.hits, truncated: r.truncated }))
          .catch((error: unknown) => {
            if (controller.signal.aborted) return;
            logger.warn("Customer search failed", error);
            setState({ phase: "error" });
          });
      },
      q ? DEBOUNCE_MS : 0
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, q, stayId]);

  const close = () => {
    setOpen(false);
    setQ("");
  };

  return (
    <div className="grid gap-2" data-testid="customer-picker">
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn-secondary"
          disabled={disabled}
          aria-expanded={open}
          onClick={() => (open ? close() : setOpen(true))}
        >
          {text("button")}
        </button>
        <button
          type="button"
          className="t-caption underline"
          aria-expanded={helpOpen}
          aria-label={text("helpLabel")}
          onClick={() => setHelpOpen((v) => !v)}
        >
          ⓘ
        </button>
      </div>
      {helpOpen && <p className="t-caption">{text("help")}</p>}
      {open && (
        <div className="grid gap-2" role="group" aria-label={text("title")}>
          <input
            className="input"
            type="search"
            maxLength={100}
            value={q}
            placeholder={text("search")}
            aria-label={text("search")}
            onChange={(e) => setQ(e.target.value)}
          />
          {state.phase === "loading" && <p className="t-caption">{text("loading")}</p>}
          {state.phase === "error" && <p role="alert">{text("failed")}</p>}
          {state.phase === "done" && state.hits.length === 0 && (
            <p className="t-caption">{text("empty")}</p>
          )}
          {state.phase === "done" && (
            <ul className="grid gap-1" data-testid="customer-hits">
              {state.hits.map((hit) => (
                <li key={hit.key}>
                  <button
                    type="button"
                    className="text-left underline"
                    onClick={() => {
                      onPick(hit);
                      close();
                    }}
                  >
                    {hit.name}
                    {hit.address ? ` · ${hit.address}` : ""}
                  </button>
                  <p className="t-caption">
                    {text(`source.${hit.source}`)}
                    {hit.sourceName ? ` (${hit.sourceName})` : ""} ·{" "}
                    {text(`why.${hit.why.code}`, { meters: hit.why.distanceM ?? "—" })}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {state.phase === "done" && state.truncated && (
            <p className="t-caption">{text("truncated")}</p>
          )}
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                onNone();
                close();
              }}
            >
              {text("none")}
            </button>
            {q.trim() && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  onFreeText(q.trim());
                  close();
                }}
              >
                {text("free", { text: q.trim() })}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
