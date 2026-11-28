import { useRef, useState } from "react";
import type { JSX } from "react";

import { useTranslation } from "../../hooks/useTranslation";
import { updateVisit } from "../../lib/api/places";
import { logger } from "../../lib/logger";
import { saveErrorKey } from "../../lib/saveErrorMessage";
import type { Place, PlaceVisit } from "../../types/place";
import PassPlacePicker from "../Roadtrips/PassPlacePicker";
import Dialog from "../ui/Dialog";
import InlineError from "../ui/InlineError";

/**
 * "Ort ändern" (rc.52): moves a visit to another of the account's places, for a visit filed on a
 * wrongly merged place. The visit keeps its id, so photos, documents and costs move with it.
 */
export function MoveVisitDialog({
  visit,
  near,
  onClose,
  onMoved,
}: {
  visit: PlaceVisit;
  near: { lat: number | null; lon: number | null };
  onClose: () => void;
  onMoved: (place: Place) => void;
}): JSX.Element {
  const { t } = useTranslation(["places", "common"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One move at a time: a second pick while the first saves would race it (Codex review).
  const saving = useRef(false);

  const pick = async (place: Place): Promise<void> => {
    if (saving.current) return;
    if (place.id === visit.placeId) {
      setError(t("places:visitList.moveSamePlace"));
      return;
    }
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      await updateVisit(visit.id, { placeId: place.id });
      onMoved(place);
    } catch (err: unknown) {
      logger.error({ err }, "MoveVisitDialog: moving the visit failed");
      setError(t(saveErrorKey(err, "places:visitList.moveFailed")));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("places:visitList.moveTitle")}
      busy={busy}
      testId="move-visit-dialog"
    >
      <div className="flex flex-col gap-3">
        <p className="t-caption">{t("places:visitList.moveHint")}</p>
        <PassPlacePicker near={near} onPick={(place) => void pick(place)} />
        {error && <InlineError testId="move-visit-error">{error}</InlineError>}
      </div>
    </Dialog>
  );
}
