import { useState } from "react";
import type { JSX } from "react";

import { useDocumentCount } from "../../hooks/useDocumentCount";
import { useTranslation } from "../../hooks/useTranslation";
import { DELETE_BUTTON_CLASS } from "../../lib/deleteConfirm";
import type { Trip } from "../../types";
import ConfirmModal from "../ui/ConfirmModal";

type Choice = "unlink" | "delete";

/** Entries of the trip's own kinds that outlive it (the trip delete keeps them as single entries). */
function keptEntryCount(trip: Trip): number {
  return (
    (trip.flights?.length ?? 0) +
    (trip.cruises?.length ?? 0) +
    (trip.lodgingStays?.length ?? 0) +
    (trip.railJourneys?.length ?? 0) +
    (trip.busJourneys?.length ?? 0) +
    (trip.ferryJourneys?.length ?? 0) +
    (trip.rentalBookings?.length ?? 0)
  );
}

/**
 * "Verknüpfung lösen…": ONE question with two clear answers and what each costs. Nothing is
 * pre-selected and the confirm button stays off until one is picked, so a stray Enter destroys
 * nothing. "Nur Verknüpfung lösen" keeps both copies; "Reise löschen" deletes the reader's copy only.
 */
export default function TripUnlinkModal({
  trip,
  busy,
  onClose,
  onUnlink,
  onDelete,
}: {
  trip: Trip;
  busy: boolean;
  onClose: () => void;
  onUnlink: () => Promise<boolean>;
  onDelete: () => void;
}): JSX.Element {
  const { t } = useTranslation(["trips", "common"]);
  const [choice, setChoice] = useState<Choice | null>(null);
  const documents = useDocumentCount({ type: "trip", id: trip.id });
  const photos = trip.photoCount ?? trip.photos?.length ?? 0;

  const confirm = async (): Promise<void> => {
    if (choice === "delete") {
      onClose();
      onDelete();
    } else if (choice === "unlink") {
      if (await onUnlink()) onClose();
    }
  };

  const options: { value: Choice; title: string; text: string }[] = [
    {
      value: "unlink",
      title: t("trips:unlink.keepTitle"),
      text: t("trips:unlink.keepText"),
    },
    {
      value: "delete",
      title: t("trips:unlink.deleteTitle"),
      text: t("trips:unlink.deleteText", {
        entries: keptEntryCount(trip),
        photos,
        documents: documents ?? 0,
      }),
    },
  ];

  return (
    <ConfirmModal
      isOpen
      isLoading={busy}
      onClose={onClose}
      onConfirm={() => void confirm()}
      title={t("trips:unlink.title")}
      message={t("trips:unlink.question", { name: trip.name })}
      confirmText={
        choice === "delete" ? t("trips:unlink.deleteConfirm") : t("trips:unlink.confirm")
      }
      confirmButtonClass={choice === "delete" ? DELETE_BUTTON_CLASS : "btn-primary"}
      confirmDisabled={choice === null}
      focusCancel
    >
      <fieldset className="flex flex-col gap-3" data-testid="trip-unlink-choices">
        <legend className="sr-only">{t("trips:unlink.title")}</legend>
        {options.map((o) => (
          <label
            key={o.value}
            className="flex cursor-pointer items-start gap-3 rounded-lg p-3"
            style={{
              border: `1px solid ${choice === o.value ? "var(--accent)" : "var(--color-border)"}`,
            }}
          >
            <input
              type="radio"
              name="trip-unlink-choice"
              value={o.value}
              checked={choice === o.value}
              onChange={() => setChoice(o.value)}
              className="mt-1"
            />
            <span className="flex flex-col gap-1 text-sm">
              <span className="font-semibold">{o.title}</span>
              <span className="t-caption">{o.text}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </ConfirmModal>
  );
}
