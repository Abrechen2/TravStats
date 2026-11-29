import DateField from "../../../components/ui/DateField";
import { useState, type JSX } from "react";
import { useTranslation } from "../../../hooks/useTranslation";
import { parseCoordinateInput } from "../../../lib/coordinateParse";
import {
  categoryOf,
  PLACE_RADIUS_DEFAULT,
  PLACE_RADIUS_MAX,
  PLACE_RADIUS_MIN,
  type FixedPlace,
  type FixedPlaceInput,
  type GeocodeCandidate,
  type PlaceWindow,
} from "../../../lib/api/travtrackPlaces";
import AddressPicker from "./AddressPicker";
import Button from "../../ui/Button";
import { Field, Input, Select } from "../../ui/Field";
import { RowFailure } from "../location/useRowAction";

const NS = "settings:tt.places";
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
/** What the category select offers; `own` is `other` with the user's own label. */
type CategoryChoice = "office" | "customer" | "other" | "own";
const DEFAULT_WINDOW: PlaceWindow = { days: [1, 2, 3, 4, 5], from: "08:00", until: "18:00" };

/** What the editor hands back: the full body, or radius and window for home. */
export type PlaceDraft =
  | { home: false; input: FixedPlaceInput }
  | { home: true; input: { radiusM: number; window: PlaceWindow | null } };

/**
 * The inline form of one fixed place: name, kind, centre, radius and an
 * optional weekday/time window. Home is edited by radius and window only — its
 * centre is the residence, changed under the profile, never here.
 */
export default function PlaceEditor({
  place,
  busy,
  error,
  onSave,
  onCancel,
  onRetry,
}: {
  /** null = a new place. */
  place: FixedPlace | null;
  busy: boolean;
  error: string | null;
  onSave: (draft: PlaceDraft) => void;
  onCancel: () => void;
  onRetry: () => void;
}): JSX.Element {
  const { t } = useTranslation(["settings"]);
  const home = place?.kind === "home";
  const [name, setName] = useState(place?.name ?? "");
  const initialCategory = place ? categoryOf(place) : "office";
  const [category, setCategory] = useState<CategoryChoice>(
    place?.categoryLabel ? "own" : initialCategory === "home" ? "other" : initialCategory
  );
  const [label, setLabel] = useState(place?.categoryLabel ?? "");
  // A place picked by address keeps it; one typed as coordinates opens in the coordinate field.
  const [byAddress, setByAddress] = useState(!place || !!place.address);
  const [picked, setPicked] = useState<GeocodeCandidate | null>(
    place?.address && place.lat != null && place.lon != null
      ? {
          address: place.address,
          lat: place.lat,
          lon: place.lon,
          zone: place.zone ?? null,
          externalRef: place.externalRef ?? null,
        }
      : null
  );
  const [validFrom, setValidFrom] = useState(place?.validFrom ?? "");
  const [validUntil, setValidUntil] = useState(place?.validUntil ?? "");
  const [centre, setCentre] = useState(
    place?.lat != null && place.lon != null ? `${place.lat}, ${place.lon}` : ""
  );
  const [radius, setRadius] = useState(String(place?.radiusM ?? PLACE_RADIUS_DEFAULT));
  const [timed, setTimed] = useState(place?.window != null);
  const [days, setDays] = useState<number[]>(place?.window?.days ?? DEFAULT_WINDOW.days);
  const [from, setFrom] = useState(place?.window?.from ?? DEFAULT_WINDOW.from);
  const [until, setUntil] = useState(place?.window?.until ?? DEFAULT_WINDOW.until);

  const typed = parseCoordinateInput(centre);
  const point = byAddress ? (picked ? { lat: picked.lat, lon: picked.lon } : null) : typed;
  const labelOk = category !== "own" || label.trim() !== "";
  const datesOk = !validFrom || !validUntil || validUntil >= validFrom;
  const radiusM = Number(radius);
  const radiusOk =
    Number.isInteger(radiusM) && radiusM >= PLACE_RADIUS_MIN && radiusM <= PLACE_RADIUS_MAX;
  const windowOk = !timed || (days.length > 0 && from !== "" && until !== "");
  const valid =
    radiusOk && windowOk && (home || (name.trim() !== "" && point !== null && labelOk && datesOk));
  const window: PlaceWindow | null = timed ? { days: [...days].sort(), from, until } : null;

  const save = (): void => {
    if (!valid) return;
    if (home) {
      onSave({ home: true, input: { radiusM, window } });
    } else if (point) {
      const stored = category === "own" ? "other" : category;
      onSave({
        home: false,
        input: {
          name: name.trim(),
          kind: stored === "office" ? "work" : "custom",
          category: stored,
          categoryLabel: category === "own" ? label.trim() : null,
          lat: point.lat,
          lon: point.lon,
          address: byAddress && picked ? picked.address : null,
          externalRef: byAddress && picked ? picked.externalRef : null,
          radiusM,
          window,
          validFrom: validFrom || null,
          validUntil: validUntil || null,
        },
      });
    }
  };

  const toggleDay = (day: number): void =>
    setDays((current) =>
      current.includes(day) ? current.filter((d) => d !== day) : [...current, day]
    );

  return (
    <div
      className="flex flex-col"
      style={{ gap: "var(--ts-space-sm)" }}
      role="group"
      aria-label={t(`${NS}.editor.${place ? "edit" : "add"}`)}
    >
      {home ? (
        <p className="t-caption" style={{ margin: 0 }}>
          {t(`${NS}.editor.homeNote`)}
        </p>
      ) : (
        <>
          <Field label={t(`${NS}.editor.name`)} htmlFor="tt-place-name">
            <Input
              id="tt-place-name"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label={t(`${NS}.editor.kind`)} htmlFor="tt-place-kind">
            <Select
              id="tt-place-kind"
              value={category}
              onChange={(e) => setCategory(e.target.value as CategoryChoice)}
            >
              <option value="office">{t(`${NS}.categories.office`)}</option>
              <option value="customer">{t(`${NS}.categories.customer`)}</option>
              <option value="other">{t(`${NS}.categories.other`)}</option>
              <option value="own">{t(`${NS}.categories.own`)}</option>
            </Select>
          </Field>
          {category === "own" ? (
            <Field label={t(`${NS}.editor.ownKind`)} htmlFor="tt-place-own-kind">
              <Input
                id="tt-place-own-kind"
                value={label}
                maxLength={40}
                onChange={(e) => setLabel(e.target.value)}
              />
            </Field>
          ) : null}
          {byAddress ? (
            <AddressPicker selected={picked} onSelect={setPicked} />
          ) : (
            <Field
              label={t(`${NS}.editor.centre`)}
              htmlFor="tt-place-centre"
              hint={t(`${NS}.editor.centreHint`)}
              error={
                centre.trim() !== "" && typed === null ? t(`${NS}.editor.centreInvalid`) : undefined
              }
            >
              <Input
                id="tt-place-centre"
                value={centre}
                onChange={(e) => setCentre(e.target.value)}
              />
            </Field>
          )}
          <Button onClick={() => setByAddress((v) => !v)}>
            {byAddress ? t(`${NS}.editor.useCoordinates`) : t(`${NS}.editor.useAddress`)}
          </Button>
          <div className="flex flex-wrap" style={{ gap: "var(--ts-space-sm)" }}>
            <Field label={t(`${NS}.editor.validFrom`)} htmlFor="tt-place-valid-from">
              <DateField
                id="tt-place-valid-from"
                kind="date"
                value={validFrom}
                onChange={(e) => setValidFrom(e.target.value)}
              />
            </Field>
            <Field
              label={t(`${NS}.editor.validUntil`)}
              htmlFor="tt-place-valid-until"
              error={datesOk ? undefined : t(`${NS}.editor.validOrder`)}
            >
              <DateField
                id="tt-place-valid-until"
                kind="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
              />
            </Field>
          </div>
        </>
      )}
      <Field
        label={t(`${NS}.editor.radius`)}
        htmlFor="tt-place-radius"
        hint={t(`${NS}.editor.radiusHint`, { min: PLACE_RADIUS_MIN, max: PLACE_RADIUS_MAX })}
        error={
          radiusOk
            ? undefined
            : t(`${NS}.editor.radiusInvalid`, { min: PLACE_RADIUS_MIN, max: PLACE_RADIUS_MAX })
        }
      >
        <Input
          id="tt-place-radius"
          type="number"
          inputMode="numeric"
          min={PLACE_RADIUS_MIN}
          max={PLACE_RADIUS_MAX}
          value={radius}
          onChange={(e) => setRadius(e.target.value)}
        />
      </Field>
      <label className="flex items-center t-body" style={{ gap: "var(--ts-space-sm)" }}>
        <input type="checkbox" checked={timed} onChange={(e) => setTimed(e.target.checked)} />
        {t(`${NS}.editor.timed`)}
      </label>
      {timed ? (
        <div className="flex flex-col" style={{ gap: "var(--ts-space-sm)" }}>
          <div className="flex flex-wrap" style={{ gap: "var(--ts-space-xs)" }}>
            {WEEKDAYS.map((day) => (
              <Button
                key={day}
                aria-pressed={days.includes(day)}
                variant={days.includes(day) ? "primary" : undefined}
                onClick={() => toggleDay(day)}
              >
                {t(`${NS}.days.${day}`)}
              </Button>
            ))}
          </div>
          {days.length === 0 ? (
            <p role="alert" className="t-caption" style={{ margin: 0 }}>
              {t(`${NS}.editor.daysNeeded`)}
            </p>
          ) : null}
          <div className="flex flex-wrap" style={{ gap: "var(--ts-space-sm)" }}>
            <Field label={t(`${NS}.editor.from`)} htmlFor="tt-place-from">
              <DateField
                id="tt-place-from"
                kind="time"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </Field>
            <Field label={t(`${NS}.editor.until`)} htmlFor="tt-place-until">
              <DateField
                id="tt-place-until"
                kind="time"
                value={until}
                onChange={(e) => setUntil(e.target.value)}
              />
            </Field>
          </div>
          <p className="t-caption" style={{ margin: 0 }}>
            {t(`${NS}.editor.windowHint`)}
          </p>
        </div>
      ) : null}
      <div className="flex" style={{ gap: "var(--ts-space-sm)" }}>
        <Button variant="primary" disabled={!valid || busy} onClick={save}>
          {t(`${NS}.editor.save`)}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          {t(`${NS}.editor.cancel`)}
        </Button>
      </div>
      <RowFailure error={error} onRetry={onRetry} />
    </div>
  );
}
