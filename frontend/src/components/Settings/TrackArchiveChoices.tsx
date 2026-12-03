/**
 * What the track import asks of the user beyond "take these files": the ride's
 * day for a GPX with no timestamps, and the vehicle (Auto, Motorrad, …) — one
 * for the whole batch, or one per file. A day the user typed is marked as
 * theirs; nothing here guesses a duration.
 */

import { useTranslation } from "../../hooks/useTranslation";
import { profileWallClock } from "../../lib/profileInstant";
import { ROADTRIP_VEHICLES } from "../../shared/tour/roadtrip";
import type { TrackArchiveChoice, TrackArchiveFileOutcome } from "../../lib/api/trackArchive";

/** The day (`YYYY-MM-DD`) of a file's modification time, on the profile clock. */
export function modifiedDay(file: File): string {
  return profileWallClock(new Date(file.lastModified))?.slice(0, 10) ?? "";
}

/**
 * The first choices for a fresh preview: the vehicle the file's app suggests
 * (the user may change it) and, where the file names no day at all, the day it
 * was last modified. Only fills what the server left open.
 */
export function defaultChoices(
  files: readonly TrackArchiveFileOutcome[],
  picked: readonly File[]
): Record<string, TrackArchiveChoice> {
  const out: Record<string, TrackArchiveChoice> = {};
  for (const f of files) {
    const choice: TrackArchiveChoice = {};
    // A vehicle is preselected only where a per-file control lets the user correct it.
    if (f.suggestedVehicle) choice.vehicle = f.suggestedVehicle;
    if (f.untimed && f.untimed.date === null) {
      const source = picked.find((p) => p.name === f.file);
      const day = source ? modifiedDay(source) : "";
      if (day) choice.date = day;
    }
    if (Object.keys(choice).length > 0) out[f.file] = choice;
  }
  return out;
}

const selectClass = "rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-xs";

export function VehicleSelect({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}): JSX.Element {
  const { t } = useTranslation(["roadtrips"]);
  return (
    <select
      aria-label={label}
      className={selectClass}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{t("roadtrips:trackArchive.vehicleNone")}</option>
      {ROADTRIP_VEHICLES.map((v) => (
        <option key={v} value={v}>
          {t(`roadtrips:vehicle.${v}`)}
        </option>
      ))}
    </select>
  );
}

/** Day, optional start and vehicle for one GPX that came without timestamps. */
export function UntimedFileControls({
  outcome,
  choice,
  onChange,
}: {
  outcome: TrackArchiveFileOutcome;
  choice: TrackArchiveChoice;
  onChange: (next: TrackArchiveChoice) => void;
}): JSX.Element | null {
  const { t } = useTranslation(["roadtrips"]);
  const untimed = outcome.untimed;
  if (!untimed && !outcome.suggestedVehicle) return null;
  const date = choice.date ?? untimed?.date ?? "";
  const source = choice.date ? "user" : (untimed?.dateSource ?? null);
  return (
    <span className="mt-1 flex flex-wrap items-center gap-2">
      {outcome.sourceApp && (
        <span className="rounded-sm bg-(--bg-surface) px-1.5 py-0.5">{outcome.sourceApp}</span>
      )}
      {untimed && (
        <>
          <input
            type="date"
            aria-label={t("roadtrips:trackArchive.dateLabel", { name: outcome.file })}
            className={selectClass}
            value={date}
            onChange={(e) => onChange({ ...choice, date: e.target.value || null })}
          />
          <input
            type="time"
            aria-label={t("roadtrips:trackArchive.startLabel", { name: outcome.file })}
            className={selectClass}
            value={choice.startTime ?? untimed?.startTime ?? ""}
            onChange={(e) => onChange({ ...choice, startTime: e.target.value || null })}
          />
          {source && (
            <span style={{ color: "var(--text-muted)" }}>
              {t(`roadtrips:trackArchive.dateSource.${source}`)}
            </span>
          )}
        </>
      )}
      <VehicleSelect
        value={choice.vehicle ?? outcome.vehicle ?? ""}
        onChange={(vehicle) => onChange({ ...choice, vehicle: vehicle || null })}
        label={t("roadtrips:trackArchive.vehicleFileLabel", { name: outcome.file })}
      />
    </span>
  );
}
