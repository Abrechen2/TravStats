import { useState } from "react";
import type { JSX } from "react";

import { useIsDemoAccount } from "../../hooks/useIsDemoAccount";
import { useTranslation } from "../../hooks/useTranslation";
import { useTravTrackVisible } from "../../hooks/useTravTrackVisible";
import type { Trip } from "../../types";
import TripShareDialog from "../sharing/TripShareDialog";
import { useTripSharingStore } from "../../store/tripSharingStore";
import { useTripShareDialogs } from "../sharing/useTripShareDialogs";
import OverflowMenu from "../ui/OverflowMenu";
import { useChangeHistoryMenu } from "../changeHistory/useChangeHistoryMenu";
import type { OverflowEntry } from "../ui/OverflowMenu";
import { useCoverCropStore } from "../../store/coverCropStore";
import RememberedEditor from "../provenance/RememberedEditor";
import TripPurposeAction from "../purpose/TripPurposeAction";
import { useTripLink } from "../sharing/useTripLink";
import TripPanelDialog from "./TripPanelDialog";
import TripRecutDialog from "./TripRecutDialog";
import TripUnlinkModal from "./TripUnlinkModal";
import { TripExportModal } from "./TripExportModal";
import { useTripSummaryAction } from "./useTripSummaryAction";

/**
 * "Mehr" (⋯) in the trip head, beside "Bearbeiten" (owner, 2026-11-20): the
 * actions that are used rarely or once per trip — sharing, export, offering
 * the trip to another server, the AI summary — and, last and red, delete
 * (which still asks first, in the page's confirm).
 *
 * An entry whose feature is off is absent, not greyed: the beta key, the
 * federation switch, TravTrack, the text model and the shared demo account
 * each decide for their own entries, exactly where the old buttons and cards
 * decided. The panel, keyboard and touch sizing are `ui/OverflowMenu`.
 */
/** The re-cut entry: for a trip that began before the cutover, or one that already carries a re-cut. */
const canRecut = (rule: Trip["dayRule"]): boolean =>
  rule !== undefined && (rule.startsBeforeCutover || rule.recut);

export default function TripMoreMenu({
  trip,
  language,
  onDelete,
  onChanged,
}: {
  trip: Trip;
  /** The reader's UI language; the AI summary is written in it. */
  language: string;
  onDelete: () => void;
  /** The trip changed from the menu (a traveller added, a summary written): reload it. */
  onChanged: () => void;
}): JSX.Element {
  const { t } = useTranslation(["trips", "sharing", "common", "immich"]);
  const isSharedDemo = useIsDemoAccount();
  const travTrack = useTravTrackVisible();
  const summary = useTripSummaryAction(trip, language, t, onChanged);
  const bump = useTripSharingStore((s) => s.bump);
  const shareDialogs = useTripShareDialogs(trip.id, onChanged);
  const changeHistory = useChangeHistoryMenu({
    entityType: "trip",
    entityId: trip.id,
    onRestored: onChanged,
  });
  const [exporting, setExporting] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [panel, setPanel] = useState<"provenance" | "purpose" | "unlink" | "recut" | null>(null);
  const link = useTripLink(trip.id, onChanged);

  // One "Teilen …" entry: companions, people on other servers, the code and the
  // public link are sections of its dialog. The route share stays here, for a
  // trip that is running or still ahead and only where TravTrack is offered.
  const entries: OverflowEntry[] = [
    ...(isSharedDemo
      ? []
      : [
          { key: "share", label: t("sharing:menu.share"), onSelect: () => setSharing(true) },
          ...(travTrack && trip.status !== "completed"
            ? [
                {
                  key: "share-route",
                  label: t("sharing:menu.route"),
                  onSelect: () => shareDialogs.pick("route"),
                },
              ]
            : []),
        ]),
    ...(!isSharedDemo && trip.coverImageUrl
      ? [
          {
            key: "cover-crop",
            label: t("immich:cover.crop.menuAdjust"),
            onSelect: () =>
              useCoverCropStore.getState().open({
                tripId: trip.id,
                coverImageUrl: trip.coverImageUrl!,
                initialCrop: trip.coverCrop ?? null,
                onDone: onChanged,
              }),
          },
        ]
      : []),
    { key: "export", label: t("trips:export.button"), onSelect: () => setExporting(true) },
    ...(summary.available
      ? [
          {
            key: "summary",
            label: summary.generating
              ? t("trips:menu.summaryBusy")
              : trip.summary
                ? t("trips:menu.summaryAgain")
                : t("trips:menu.summaryNone"),
            disabled: summary.generating,
            onSelect: () => void summary.generate(),
          },
        ]
      : []),
    changeHistory.entry,
    {
      key: "provenance",
      label: t("trips:menu.provenance"),
      hint: t("trips:menu.provenanceHint"),
      onSelect: () => setPanel("provenance"),
    },
    {
      key: "purpose",
      label: t("trips:menu.purpose"),
      hint: t("trips:menu.purposeHint"),
      onSelect: () => setPanel("purpose"),
    },
    // `dayRule` is on the trip only when the server knows the travel-local day (ADR 0004). A trip
    // that began after the cutover is already on the traveller's calendar: nothing to re-cut, and
    // nothing to undo unless a re-cut exists. On an older server the entry is absent.
    ...(!isSharedDemo && canRecut(trip.dayRule) && trip.startDate
      ? [
          {
            key: "recut",
            label: t("trips:menu.recut"),
            hint: t("trips:menu.recutHint"),
            onSelect: () => setPanel("recut"),
          },
        ]
      : []),
    ...(link.groupId
      ? [
          {
            key: "resync",
            label: t("sharing:people.resync"),
            hint: t("trips:menu.resyncHint"),
            disabled: link.busy,
            onSelect: () => void link.resync(),
          },
          {
            key: "unlink",
            label: t("trips:menu.unlink"),
            danger: true,
            onSelect: () => setPanel("unlink"),
          },
        ]
      : link.loadFailed
        ? [
            {
              key: "unlink",
              label: t("trips:menu.unlink"),
              disabled: true,
              disabledReason: t("trips:menu.linkLoadFailed"),
            },
          ]
        : []),
    { key: "delete", label: t("common:buttons.delete"), danger: true, onSelect: onDelete },
  ];

  return (
    <OverflowMenu
      entries={entries}
      label={t("trips:menu.label")}
      triggerLabel={t("trips:menu.more")}
      testId="trip-more-menu"
    >
      {shareDialogs.node}
      {changeHistory.node}
      {panel === "provenance" && (
        <TripPanelDialog
          title={t("trips:menu.provenance")}
          testId="trip-provenance-panel"
          onClose={() => setPanel(null)}
        >
          <RememberedEditor
            // Re-keyed on what is stored, so a reload shows the saved state, not the typed one.
            key={`${trip.provenance ?? ""}|${trip.rememberedOn ?? ""}|${trip.rememberedNote ?? ""}`}
            entryType="trip"
            entryId={trip.id}
            initial={trip}
            onSaved={() => onChanged()}
          />
        </TripPanelDialog>
      )}
      {panel === "purpose" && (
        <TripPanelDialog
          title={t("trips:menu.purpose")}
          testId="trip-purpose-panel"
          onClose={() => setPanel(null)}
        >
          <TripPurposeAction tripId={trip.id} category={trip.category} onApplied={onChanged} />
        </TripPanelDialog>
      )}
      {panel === "recut" && (
        <TripRecutDialog
          tripId={trip.id}
          alreadyRecut={trip.dayRule?.recut === true}
          onClose={() => setPanel(null)}
          onChanged={onChanged}
        />
      )}
      {panel === "unlink" && (
        <TripUnlinkModal
          trip={trip}
          busy={link.busy}
          onClose={() => setPanel(null)}
          onUnlink={link.unlink}
          onDelete={onDelete}
        />
      )}
      {exporting && <TripExportModal tripId={trip.id} onClose={() => setExporting(false)} />}
      {sharing && (
        <TripShareDialog
          tripId={trip.id}
          companionNames={trip.companions}
          onClose={() => {
            setSharing(false);
            // Offers, requests and codes made in the dialog change the head's travellers.
            bump(trip.id);
            onChanged();
          }}
          onChanged={onChanged}
          onPick={shareDialogs.pick}
        />
      )}
    </OverflowMenu>
  );
}
