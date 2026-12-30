import { useId, useState, type FormEvent } from "react";
import { Button, Dialog, Field, Input, Select, TextArea } from "../../components/ui";
import { useTranslation } from "../../hooks/useTranslation";
import type { Field as FieldSpec } from "./editorModel";
import { PlanActions } from "./planLayout";
import { FlightAirport } from "./FlightAirport";
import { flightCodes } from "./flightCodes";
import { PlanCheck } from "./PlanParts";

export interface EditorState {
  title: string;
  fields: FieldSpec[];
  value: Record<string, unknown>;
  collection?: string;
  ideaId?: string;
  review?: boolean;
  /** A new entry, not a stored one being edited. */
  added?: boolean;
}

const DIALOG_WIDTH = 740;
const DEFAULT_MAX_CHARS = 200;
const TEXTAREA_MAX_CHARS = 1000;
const HOTEL_ONLY = ["country", "city", "address"];
const JOURNEY_ONLY = ["originPlace", "arrivalDay", "arrivalTime", "arrivalTimezone"];
const JOURNEY_KINDS = ["flight", "rail", "bus", "ferry"];
const SIGNED_NUMBERS = ["latitude", "longitude"];

export default function PlanEditor({
  editor,
  busy,
  onClose,
  onSave,
}: {
  editor: EditorState;
  busy: boolean;
  onClose: () => void;
  onSave: (value: Record<string, unknown>) => Promise<boolean>;
}) {
  const { t } = useTranslation("travplan"),
    uid = useId();
  const [value, setValue] = useState(editor.value),
    [reviewed, setReviewed] = useState(!editor.review);
  const flight = editor.collection === "bookings" && value.kind === "flight";
  const codes = flightCodes(value);
  const [unpicked, setUnpicked] = useState<Record<string, boolean>>({});
  // A stored booking may predate the codes (ICAO only, taken over from the log);
  // its price or note stays editable. The handover still asks for them.
  const needsCodes = editor.added || editor.review || editor.value.kind !== "flight";
  const incomplete =
    flight && ((needsCodes && !codes.complete) || Object.values(unpicked).some(Boolean));
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (reviewed && !incomplete && (await onSave(value))) onClose();
  }
  const visible = editor.fields.filter((f) => {
    if (editor.collection !== "bookings") return true;
    if (HOTEL_ONLY.includes(f.key)) return value.kind === "hotel";
    if (JOURNEY_ONLY.includes(f.key)) return JOURNEY_KINDS.includes(String(value.kind));
    return true;
  });
  if (flight) {
    const from = visible.findIndex((f) => f.key === "originPlace");
    const to = visible.findIndex((f) => f.key === "place");
    if (from > to && to >= 0) [visible[from], visible[to]] = [visible[to], visible[from]];
  }
  function control(f: FieldSpec, id: string) {
    const text = String(value[f.key] ?? "");
    if (f.options)
      return (
        <Select
          id={id}
          aria-label={t("fields." + f.key)}
          value={text}
          onChange={(e) => setValue({ ...value, [f.key]: e.target.value })}
        >
          {f.options.map((o) => (
            <option key={o} value={o}>
              {t("options." + o, { defaultValue: o })}
            </option>
          ))}
        </Select>
      );
    if (f.type === "textarea")
      return (
        <TextArea
          id={id}
          rows={4}
          maxLength={TEXTAREA_MAX_CHARS}
          value={text}
          onChange={(e) => setValue({ ...value, [f.key]: e.target.value })}
        />
      );
    return (
      <Input
        id={id}
        type={f.type || "text"}
        required={f.required}
        maxLength={f.max || DEFAULT_MAX_CHARS}
        min={f.type === "number" && !SIGNED_NUMBERS.includes(f.key) ? 0 : undefined}
        step={f.type === "number" ? "any" : undefined}
        value={text}
        onChange={(e) =>
          setValue({
            ...value,
            [f.key]:
              e.target.value === "" && f.nullable
                ? null
                : f.type === "number"
                  ? Number(e.target.value)
                  : e.target.value,
          })
        }
      />
    );
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={editor.title}
      busy={busy}
      dirty={JSON.stringify(value) !== JSON.stringify(editor.value)}
      maxWidth={DIALOG_WIDTH}
    >
      <form onSubmit={(e) => void submit(e)}>
        <div className="grid grid-cols-1 sm:grid-cols-2" style={{ gap: "var(--ts-space-lg)" }}>
          {visible.map((f) =>
            flight && (f.key === "originPlace" || f.key === "place") ? (
              <FlightAirport
                key={f.key}
                departure={f.key === "originPlace"}
                query={f.key === "originPlace" ? codes.from : codes.to}
                onChange={(text, airport) => {
                  const departure = f.key === "originPlace";
                  const details = { ...(value.details as Record<string, unknown>) };
                  const code = departure ? "depIata" : "arrIata";
                  // Never let a stale parser value override the user's correction.
                  if (code in details) details[code] = text;
                  setUnpicked({ ...unpicked, [f.key]: !airport });
                  setValue({
                    ...value,
                    [f.key]: text,
                    details,
                    ...(airport
                      ? { [departure ? "timezone" : "arrivalTimezone"]: airport.timezone ?? null }
                      : {}),
                  });
                }}
              />
            ) : f.type === "checkbox" ? (
              <PlanCheck
                key={f.key}
                checked={value[f.key] === true}
                onChange={(checked) => setValue({ ...value, [f.key]: checked })}
              >
                {t("fields." + f.key)}
              </PlanCheck>
            ) : (
              <div key={f.key} className={f.type === "textarea" ? "sm:col-span-2" : undefined}>
                <Field label={t("fields." + f.key)} htmlFor={uid + f.key}>
                  {control(f, uid + f.key)}
                </Field>
              </div>
            )
          )}
        </div>
        {incomplete && (
          <p className="t-body" role="status">
            {t("airport.required")}
          </p>
        )}
        {editor.review && value.priceGroupId ? <p className="t-body">{t("groupPrice")}</p> : null}
        {editor.review && (
          <PlanCheck checked={reviewed} onChange={setReviewed}>
            {t("review.confirm")}
          </PlanCheck>
        )}
        <PlanActions>
          <Button type="submit" variant="primary" disabled={busy || !reviewed || incomplete}>
            {busy ? t("saving") : t("save")}
          </Button>
        </PlanActions>
      </form>
    </Dialog>
  );
}
