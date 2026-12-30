import { useTranslation } from "../../../hooks/useTranslation";
import { Button, Card } from "../../../components/ui";
import type { PlanBooking } from "../../../lib/api/travplan";
import { PlanActions, PlanCardHead, PlanGrid, PlanGrow, PlanRow, PlanStack } from "../planLayout";
import ImportPanel from "../ImportPanel";
import { BookingPlanToggle } from "../BookingPlanToggle";
import { ownsPlan, type PlanCtx } from "../planContext";
import { planRange } from "../format";

export function ImportSection({ ctx }: { ctx: PlanCtx }) {
  const { t } = useTranslation("travplan"),
    { plan, state, busy, mutate, edit, onError, tripId, documents } = ctx;
  return (
    <>
      <p className="t-body">{t("bookingsIntro")}</p>
      <PlanActions>
        {ownsPlan(plan) ? (
          <Button disabled={busy} onClick={() => void mutate({ type: "refresh_existing" })}>
            {t("refreshExisting")}
          </Button>
        ) : (
          <p className="t-caption">{t("members.ownerSteps")}</p>
        )}
        <Button
          variant="primary"
          onClick={() => edit("bookings", undefined, { review: true, title: t("manualBooking") })}
        >
          {t("manualBooking")}
        </Button>
      </PlanActions>
      <PlanGrid>
        <ImportPanel
          key={tripId}
          plan={plan}
          onError={onError}
          busy={busy}
          onDraft={(b: PlanBooking) => edit("bookings", b, { review: true })}
          onReplace={(placeholderId, b) =>
            mutate({
              type: "replace_placeholder",
              placeholderId,
              value: b as unknown as Record<string, unknown>,
            })
          }
        />
        <PlanStack>
          <Card>
            {state.bookings.map((b) => (
              <PlanRow key={b.id}>
                <PlanGrow>
                  <h3 className="t-card-title">{b.title}</h3>
                  <p className="t-body">
                    {[planRange(b.day, b.endDay), b.time].filter(Boolean).join(" · ")}
                  </p>
                  <p className="t-caption">
                    {b.amount === null ? t("review.unknown") : b.amount + " " + b.currency} ·{" "}
                    {t("review.source")}: {b.source}
                  </p>
                  <PlanActions>
                    <Button
                      disabled={state.items.some((i) => i.bookingId === b.id && i.source !== null)}
                      onClick={() => edit("bookings", b, { review: true })}
                    >
                      {t("edit")}
                    </Button>
                    <BookingPlanToggle state={state} bookingId={b.id} busy={busy} mutate={mutate} />
                  </PlanActions>
                </PlanGrow>
              </PlanRow>
            ))}
          </Card>
          {ownsPlan(plan) && (
            <Card>
              <PlanCardHead title={t("documents")} />
              {documents.map((d) => (
                <PlanRow key={d.id}>
                  <a
                    href={d.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: "var(--ts-info)" }}
                  >
                    {d.displayName}
                  </a>
                </PlanRow>
              ))}
            </Card>
          )}
        </PlanStack>
      </PlanGrid>
    </>
  );
}
