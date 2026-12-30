/**
 * Recordings out as files and back in (2.7).
 *
 * The spreadsheet carries tours as rows — name, activity, points — but not
 * what was recorded on them, so a spreadsheet alone moves a tour without its
 * line. This section is the other half: every recording as a GPX file in one
 * ZIP, and GPX, TCX, FIT or ZIP files read back. Our own files carry the
 * measured figures and land on their tour again; anyone else's file becomes a
 * day tour of its own.
 *
 * Reading in previews first and writes only on confirmation, as the
 * spreadsheet import does — a ZIP can hold hundreds of recordings.
 */

import { useCallback, useState } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import {
  TrackArchiveRefused,
  TrackArchiveTooLarge,
  trackArchiveApi,
  type TrackArchiveChoice,
  type TrackArchiveImportResult,
} from "../../lib/api/trackArchive";
import { UntimedFileControls, VehicleSelect, defaultChoices } from "./TrackArchiveChoices";
import { downloadBlob } from "../../lib/export";
import { useToursVisible } from "../../hooks/useToursVisible";
import { Icon } from "../ui/Icon";
import { ErrorLine, SettingItem, useGuardedNavigate } from "../ui/settings";
import { useDependency, useRowCopy } from "./rowCopy";

type ExportStatus = "idle" | "running" | "failed";
type ImportStatus =
  | "idle"
  | "checking"
  | "previewed"
  | "applying"
  | "applied"
  | "failed"
  | "tooLarge"
  | TrackArchiveRefused["kind"];

/** How many file lines the preview lists before it only counts. */
const LISTED_FILES = 20;

export default function TrackArchiveSection({
  part = "both",
}: {
  /** The page draws the export under "Mitnehmen" and the import under "Einlesen". */
  part?: "export" | "import" | "both";
}): JSX.Element | null {
  const { t } = useTranslation(["roadtrips", "common", "settingsRows"]);
  const row = useRowCopy("data");
  const dependency = useDependency();
  const go = useGuardedNavigate();
  // Tours and roadtrips sit behind the beta switch; so do their files.
  const toursVisible = useToursVisible();
  const [exportStatus, setExportStatus] = useState<ExportStatus>("idle");
  const [importStatus, setImportStatus] = useState<ImportStatus>("idle");
  const [result, setResult] = useState<TrackArchiveImportResult | null>(null);
  /** Held for the confirm step, so applying sends exactly what was previewed. */
  const [pending, setPending] = useState<File[]>([]);
  /** The day and vehicle the user gave per file, and the vehicle for the whole batch. */
  const [choices, setChoices] = useState<Record<string, TrackArchiveChoice>>({});
  const [batchVehicle, setBatchVehicle] = useState("");

  const handleExport = useCallback(async () => {
    setExportStatus("running");
    try {
      const file = await trackArchiveApi.downloadAll();
      downloadBlob(file.blob, file.filename);
      setExportStatus("idle");
    } catch {
      setExportStatus("failed");
    }
  }, []);

  const run = useCallback(
    async (
      files: File[],
      dryRun: boolean,
      given: Record<string, TrackArchiveChoice>,
      vehicle: string
    ) => {
      setImportStatus(dryRun ? "checking" : "applying");
      try {
        const options = { vehicle: vehicle || null, choices: given };
        return await trackArchiveApi.importFiles(files, dryRun, options);
      } catch (err) {
        if (err instanceof TrackArchiveRefused) setImportStatus(err.kind);
        else setImportStatus(err instanceof TrackArchiveTooLarge ? "tooLarge" : "failed");
        return null;
      }
    },
    []
  );

  /** One preview; on a fresh selection a second one with the first defaults (app's vehicle, file's day). */
  const preview = useCallback(
    async (
      files: File[],
      given: Record<string, TrackArchiveChoice>,
      vehicle: string,
      fresh: boolean
    ) => {
      let outcome = await run(files, true, given, vehicle);
      if (outcome && fresh) {
        const defaults = defaultChoices(outcome.files, files);
        if (Object.keys(defaults).length > 0) {
          setChoices(defaults);
          // A refused second preview keeps its error: the first one no longer
          // says what applying with these defaults would do.
          outcome = await run(files, true, defaults, vehicle);
        }
      }
      if (outcome) {
        setResult(outcome);
        setImportStatus("previewed");
      }
    },
    [run]
  );

  const apply = useCallback(async () => {
    const outcome = await run(pending, false, choices, batchVehicle);
    if (outcome) {
      setResult(outcome);
      setImportStatus("applied");
    }
  }, [run, pending, choices, batchVehicle]);

  const handleFiles = useCallback(
    (list: FileList | null) => {
      const files = list ? Array.from(list) : [];
      if (files.length === 0) return;
      setPending(files);
      setResult(null);
      setChoices({});
      setBatchVehicle("");
      void preview(files, {}, "", true);
    },
    [preview]
  );

  const changeChoice = useCallback(
    (file: string, next: TrackArchiveChoice) => {
      const merged = { ...choices, [file]: next };
      setChoices(merged);
      void preview(pending, merged, batchVehicle, false);
    },
    [choices, pending, batchVehicle, preview]
  );

  const changeBatchVehicle = useCallback(
    (vehicle: string) => {
      setBatchVehicle(vehicle);
      void preview(pending, choices, vehicle, false);
    },
    [choices, pending, preview]
  );

  const reset = useCallback(() => {
    setImportStatus("idle");
    setResult(null);
    setPending([]);
    setChoices({});
    setBatchVehicle("");
  }, []);

  const files = result?.files ?? [];
  const count = (action: string) => files.filter((f) => f.action === action).length;
  const writable = count("attach") + count("createTour");
  // Past the cap only the files that ask something of the user stay listed: a day
  // that cannot be typed is a file that cannot be imported.
  const listed = files.filter((f, i) => i < LISTED_FILES || f.untimed || f.suggestedVehicle);
  const busy = importStatus === "checking" || importStatus === "applying";

  const exportCopy = row("gpxzip");
  const importCopy = row("gpxin");
  // Tours off: the rows stay, with the reason and the jump that turns them on.
  const off = toursVisible
    ? undefined
    : dependency("toursOff", () => go("/settings/reisearten#domains"));

  return (
    <>
      {part !== "import" && (
        <SettingItem
          title={exportCopy.title}
          sub={exportCopy.sub}
          dependency={off}
          error={exportStatus === "failed" ? t("roadtrips:trackArchive.exportFailed") : undefined}
          control={
            <button
              type="button"
              onClick={handleExport}
              disabled={exportStatus === "running" || Boolean(off)}
              className="btn-secondary inline-flex items-center gap-2"
            >
              <Icon name="download" size={14} />
              {exportStatus === "running"
                ? t("roadtrips:trackArchive.exportRunning")
                : (exportCopy.btn ?? t("roadtrips:trackArchive.exportButton"))}
            </button>
          }
        />
      )}

      {part !== "export" && (
        <SettingItem
          title={importCopy.title}
          sub={importCopy.sub}
          help={importCopy.help}
          dependency={off}
          control={
            <label className="btn-secondary inline-flex cursor-pointer items-center gap-2">
              <Icon name="upload" size={14} />
              {importStatus === "checking"
                ? t("roadtrips:trackArchive.checking")
                : (importCopy.btn ?? t("roadtrips:trackArchive.choose"))}
              <input
                type="file"
                multiple
                accept=".gpx,.tcx,.fit,.zip"
                className="sr-only"
                aria-label={t("roadtrips:trackArchive.choose")}
                disabled={busy || Boolean(off)}
                onChange={(e) => {
                  handleFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
          }
        >
          {result && (
            <div className="space-y-2 text-xs">
              <p style={{ color: "var(--text-muted)" }}>
                {importStatus === "applied"
                  ? t("roadtrips:trackArchive.applied")
                  : t("roadtrips:trackArchive.preview")}
              </p>
              <p>
                {t("roadtrips:trackArchive.counts", {
                  attach: count("attach"),
                  createTour: count("createTour"),
                  duplicate: count("duplicate"),
                  error: count("error"),
                })}
              </p>
              {importStatus === "previewed" && (
                <label className="flex flex-wrap items-center gap-2">
                  <span>{t("roadtrips:trackArchive.vehicleBatch")}</span>
                  <VehicleSelect
                    value={batchVehicle}
                    onChange={changeBatchVehicle}
                    label={t("roadtrips:trackArchive.vehicleBatch")}
                  />
                </label>
              )}
              <ul className="space-y-1">
                {listed.map((f, i) => (
                  <li
                    key={`${f.file}-${i}`}
                    style={f.action === "error" ? { color: "var(--ts-bad)" } : undefined}
                  >
                    <span className="font-medium">{f.file}</span>
                    {" — "}
                    {f.action === "error"
                      ? t(`roadtrips:trackArchive.errors.${f.message ?? "unreadable"}`, {
                          name: f.tourName ?? "",
                        })
                      : t(`roadtrips:trackArchive.actions.${f.action}`, { name: f.tourName ?? "" })}
                    {importStatus === "previewed" && (
                      <UntimedFileControls
                        outcome={f}
                        choice={choices[f.file] ?? {}}
                        onChange={(next) => changeChoice(f.file, next)}
                      />
                    )}
                  </li>
                ))}
              </ul>
              {files.length > listed.length && (
                <p style={{ color: "var(--text-muted)" }}>
                  {t("roadtrips:trackArchive.more", { count: files.length - listed.length })}
                </p>
              )}

              {importStatus === "previewed" && (
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => void apply()}
                    disabled={writable === 0}
                    className="btn-primary text-sm disabled:opacity-50"
                  >
                    {t("roadtrips:trackArchive.apply", { count: writable })}
                  </button>
                  <button
                    type="button"
                    onClick={reset}
                    className="rounded-md border border-[var(--border)] px-3 py-2 text-sm"
                  >
                    {t("common:buttons.cancel")}
                  </button>
                </div>
              )}
            </div>
          )}

          {importStatus === "failed" && <ErrorLine>{t("roadtrips:trackArchive.failed")}</ErrorLine>}
          {(["tooLarge", "damaged", "tooMany", "rateLimited"] as const).map((state) =>
            importStatus === state ? (
              <ErrorLine key={state}>{t(`roadtrips:trackArchive.${state}`)}</ErrorLine>
            ) : null
          )}
        </SettingItem>
      )}
    </>
  );
}
