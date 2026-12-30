import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "../../hooks/useTranslation";
import { travplanApi, type PlanCollection, type PlanState } from "../../lib/api/travplan";
import { getRemotePlanSource, remotePlanPath } from "../../lib/api/remotePlans";
import { documentsApi, type TravelDocument } from "../../lib/api/documents";
import { logger } from "../../lib/logger";
import { Button, EmptyState, PageHeader, SectionLabel } from "../../components/ui";
import { usePlan } from "./usePlan";
import PlanEditor, { type EditorState } from "./PlanEditor";
import { editors, newEntry, settingFields } from "./editorModel";
import { PlanActions, PlanLink, PlanNotice } from "./planLayout";
import { calendarDays, entryRecord, ownsPlan, type PlanCtx } from "./planContext";
import { OverviewSection } from "./sections/OverviewSection";
import { WorkspaceSection } from "./sections/WorkspaceSection";
import { ImportSection } from "./sections/ImportSection";
import { TransferSection } from "./sections/TransferSection";
import { PackingSection } from "./sections/PackingSection";
import { BudgetSection } from "./sections/BudgetSection";
import { PlanActualPanel } from "./sections/PlanActualPanel";
import PlanAI from "./PlanAI";
import { RouteSection } from "./route/RouteSection";
import { DaysAndMap } from "./days/DaysAndMap";
import { PlanDeleteDialog } from "./PlanDeleteDialog";
import { PlanMenu } from "./PlanMenu";
import { useMutationUndoToast } from "./useMutationUndoToast";
import { useCollab } from "./useCollab";
import { PlanMembersDialog } from "./PlanMembersDialog";
import { MemberNoteCard, MemberNotices } from "./MemberPanels";
import { PlanHandover } from "./PlanHandover";
import { PlanDocumentsPanel } from "./PlanDocumentsPanel";
import { planRange } from "./format";
import { makeRunStep } from "./drop/runStep";
import { BookingDropDialog } from "./drop/BookingDropDialog";
import type { DropTarget } from "./drop/matchBooking";

export const PLAN_SECTIONS = [
  "days",
  "overview",
  "workspace",
  "import",
  "transfer",
  "ai",
  "packing",
  "budget",
  "handover",
  "actual",
];

/**
 * The days are the plan (spec 2026-11-28 §4.3); everything else is reached from "Mehr", so no
 * strip of equal tabs competes with them.
 */
const MENU_SECTIONS = [
  "overview",
  "workspace",
  "import",
  "packing",
  "budget",
  "transfer",
  "ai",
  "handover",
  "actual",
];
/** Where a plan opens when the address names no section. */
export const DEFAULT_SECTION = "days";
const OWNER_SECTIONS = ["ai", "handover", "actual"];

export default function PlanContent({
  tripId,
  section,
  remote = false,
}: {
  tripId: string;
  section: string;
  /** A member on another server's plan (spec 2026-11-02 §4): the owner's acts and the parsers are not theirs. */
  remote?: boolean;
}) {
  const { t } = useTranslation("travplan"),
    {
      plan,
      setPlan,
      loading,
      busy,
      error,
      setError,
      refresh,
      mutate,
      runSteps,
      quiet,
      revision,
      message,
    } = usePlan(tripId),
    [dropping, setDropping] = useState<{ hint: DropTarget | null; file: File | null } | null>(null),
    [editor, setEditor] = useState<EditorState | null>(null),
    [day, setDay] = useState<string | null>(null),
    [query, setQuery] = useState(""),
    [weatherBusy, setWeatherBusy] = useState(false),
    [suggestions, setSuggestions] = useState<string[]>([]),
    [documents, setDocuments] = useState<TravelDocument[]>([]),
    [deleting, setDeleting] = useState(false),
    [members, setMembers] = useState(false),
    navigate = useNavigate();
  const owner = !remote && plan !== null && ownsPlan(plan);
  useMutationUndoToast(
    plan?.lastMutationId,
    plan !== null,
    (mutationId) => {
      // A save in flight: keep the toast, the undo is still on offer.
      if (busy) return false;
      void mutate({ type: "undo", mutationId });
    },
    quiet
  );
  const onError = useCallback((e: unknown) => setError(message(e)), [message, setError]);
  const { collab, reload, markRead } = useCollab(tripId, plan?.revision ?? 0, onError);
  useEffect(() => {
    setEditor(null);
    setDropping(null);
    setQuery("");
    setDay(null);
    setSuggestions([]);
  }, [tripId]);
  useEffect(() => {
    // The trip is the host's: the booking pickers get no documents of this account.
    if (!owner) return;
    let live = true;
    documentsApi
      .listForEntry({ type: "trip", id: tripId })
      .then((d) => {
        if (live) setDocuments(d);
      })
      .catch((cause: unknown) => logger.warn("Failed to load trip documents", cause));
    return () => {
      live = false;
    };
  }, [tripId, plan?.revision, owner]);
  useEffect(() => {
    if (plan && day === null && plan.state.startDay) setDay(plan.state.startDay);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- day/plan are read when the plan's start day first arrives
  }, [plan?.state.startDay]);
  if (loading && !plan) return <EmptyState kind="pending" title={t("loading")} />;
  if (!plan)
    return (
      <>
        {error && <PlanNotice tone="bad">{error}</PlanNotice>}
        <PlanActions>
          {!remote && (
            <Button
              onClick={() =>
                void travplanApi
                  .create(t("newTrip"), {}, tripId)
                  .then((p) => {
                    setPlan(p);
                    setError("");
                  })
                  .catch(onError)
              }
            >
              {t("connect")}
            </Button>
          )}
          <Button onClick={() => void refresh()}>{t("refresh")}</Button>
        </PlanActions>
      </>
    );
  const state = plan.state,
    prefix = remote ? remotePlanPath(getRemotePlanSource()!) : "/plan/" + tripId;
  function edit(key: PlanCollection, row?: object, extras?: Partial<EditorState>) {
    setEditor({
      title: t(row ? "edit" : "add"),
      collection: key,
      fields: editors[key],
      value: row ? entryRecord(row) : newEntry(key, state.timezone, state.currency, day),
      added: !row,
      ...extras,
    });
  }
  async function save(value: Record<string, unknown>) {
    if (!editor) return false;
    if (editor.ideaId)
      return mutate({
        type: "assign_idea",
        ideaId: editor.ideaId,
        day: value.day as string | null,
        time: value.time as string | null,
        duration: value.duration as number | null,
      });
    if (editor.collection) {
      if (editor.collection === "packing") value = { ...value, manual: true };
      if (editor.collection === "costs" && value.kind === "estimate") value = { ...value, paid: 0 };
      return mutate({ type: "upsert", collection: editor.collection as PlanCollection, value });
    }
    const { name, ...settings } = value;
    const values = Object.fromEntries(
      settingFields.filter((f) => f.key !== "name").map((f) => [f.key, settings[f.key]])
    );
    return mutate({ type: "settings", name: String(name), values: values as Partial<PlanState> });
  }
  const editTrip = () =>
    setEditor({
      title: t("editTrip"),
      fields: settingFields,
      value: { name: plan.name, ...state },
    });
  const ctx: PlanCtx = {
    editTrip,
    plan,
    state,
    busy,
    prefix,
    tripId,
    day,
    setDay,
    days: calendarDays(state.startDay, state.endDay),
    mutate,
    edit,
    onError,
    setPlan,
    documents,
    query,
    setQuery,
    weatherBusy,
    setWeatherBusy,
    suggestions,
    setSuggestions,
    members: collab?.members ?? [],
    runStep: makeRunStep({
      runSteps,
      revision,
      busy: () => busy,
      onStale: () => setError(t("drop.undoStale")),
    }),
    dropBooking: remote ? undefined : (hint, file) => setDropping({ hint, file: file ?? null }),
  };
  return (
    <>
      <SectionLabel>{t("tagline")}</SectionLabel>
      <PageHeader
        title={plan.name}
        meta={[state.destination, planRange(state.startDay, state.endDay)]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <>
            {!remote && (
              <Button variant="primary" onClick={() => setDropping({ hint: null, file: null })}>
                {t("dropBooking")}
              </Button>
            )}
            <PlanMenu
              entries={[
                ...MENU_SECTIONS.filter(
                  (s) => (owner || !OWNER_SECTIONS.includes(s)) && (!remote || s !== "import")
                ).map((s) => ({
                  key: "section-" + s,
                  label: t(
                    s === "workspace" && state.shape === "route"
                      ? "sections.route"
                      : "sections." + s
                  ),
                  href: prefix + "/" + s,
                })),
                {
                  key: "edit",
                  label: t("editTrip"),
                  onSelect: editTrip,
                },
                {
                  key: "refresh",
                  label: t("refresh"),
                  disabled: busy,
                  onSelect: () => void refresh(),
                },
                ...(owner
                  ? [{ key: "stats", label: t("statsMode"), href: "/trips/" + tripId }]
                  : []),
                ...(!remote
                  ? [
                      {
                        key: "members",
                        label: t("members.open", {
                          count: collab?.members.filter((m) => m.status === "active").length ?? 1,
                        }),
                        onSelect: () => setMembers(true),
                      },
                    ]
                  : []),
                // The owner's alone (D3): a co-planner is not offered what the server refuses.
                ...(owner
                  ? [
                      {
                        key: "delete",
                        label: t("deletePlan.open"),
                        danger: true,
                        onSelect: () => setDeleting(true),
                      },
                    ]
                  : []),
              ]}
            />
          </>
        }
      />
      {section !== "days" && (
        <div style={{ paddingBottom: "var(--ts-space-md)" }}>
          <PlanLink to={prefix + "/days"}>{t("backToDays")}</PlanLink>
        </div>
      )}
      {error && <PlanNotice tone="bad">{error}</PlanNotice>}
      {plan.memberShares?.some((m) => !m.ok) && (
        <PlanNotice tone="bad">
          {t("members.shareFailed", {
            names: plan.memberShares
              .filter((m) => !m.ok)
              .map((m) => m.displayName || t("members.everyone"))
              .join(", "),
          })}
        </PlanNotice>
      )}
      <MemberNotices collab={collab} onRead={() => void markRead()} />
      {section === "days" && <DaysAndMap ctx={ctx} />}
      {section === "overview" && <OverviewSection ctx={ctx} />}
      {section === "overview" && <PlanDocumentsPanel tripId={tripId} revision={plan.revision} />}
      {section === "overview" && (
        <MemberNoteCard
          plan={plan}
          busy={busy}
          save={(text) => mutate({ type: "member_note", text })}
        />
      )}
      {!remote && members && collab && (
        <PlanMembersDialog
          tripId={tripId}
          collab={collab}
          onClose={() => setMembers(false)}
          onChanged={reload}
          onLeft={() => navigate("/plan")}
        />
      )}
      {section === "workspace" &&
        (state.shape === "route" ? <RouteSection ctx={ctx} /> : <WorkspaceSection ctx={ctx} />)}
      {section === "import" && !remote && <ImportSection ctx={ctx} />}
      {section === "transfer" && <TransferSection ctx={ctx} />}
      {!owner && OWNER_SECTIONS.includes(section) && (
        <PlanNotice>
          {t(section === "handover" ? "members.ownerSteps" : "members.introMember")}
        </PlanNotice>
      )}
      {section === "ai" && owner && (
        <PlanAI key={tripId} plan={plan} mutate={mutate} onError={onError} />
      )}
      {section === "packing" && <PackingSection ctx={ctx} />}
      {section === "budget" && <BudgetSection ctx={ctx} />}
      {section === "handover" && owner && (
        <PlanHandover edit={edit} plan={plan} busy={busy} mutate={mutate} />
      )}
      {owner && deleting && (
        <PlanDeleteDialog
          tripId={tripId}
          name={plan.name}
          onClose={() => setDeleting(false)}
          onDeleted={() => navigate("/plan")}
        />
      )}
      {section === "actual" && owner && <PlanActualPanel ctx={ctx} />}
      {dropping && (
        <BookingDropDialog
          ctx={ctx}
          hint={dropping.hint}
          initialFile={dropping.file}
          onClose={() => setDropping(null)}
        />
      )}
      {editor && (
        <PlanEditor
          key={editor.value.id ? String(editor.value.id) : "settings"}
          editor={editor}
          busy={busy}
          onClose={() => setEditor(null)}
          onSave={save}
        />
      )}
    </>
  );
}
