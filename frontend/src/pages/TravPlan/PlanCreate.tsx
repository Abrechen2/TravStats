import { useId, useState } from "react";
import DateRangeField from "../../components/ui/DateRangeField";
import { Button, Dialog, Field, Input } from "../../components/ui";
import { useTranslation } from "../../hooks/useTranslation";
import { currencyForCountry } from "../../shared/countryCurrency";
import { travplanApi, type PlanPlace, type PlanView } from "../../lib/api/travplan";
import { apiErrorMachineCode } from "../../lib/apiError";
import { PlanActions, PlanNotice } from "./planLayout";
import { PlacePicker } from "./route/PlacePicker";
import { entryRecord } from "./planContext";
import { newStation } from "./route/routeModel";
import { TRIP_TYPES, type TripType } from "./create/tripType";

const parseAmount = (raw: string) => {
  const n = raw.trim() === "" ? null : Number(raw);
  return n !== null && Number.isFinite(n) && n >= 0 ? n : null;
};

/**
 * A new trip in one step (spec 2026-11-28 §4.2): name, days, how you travel, who comes along and,
 * optionally, where it starts and what it may cost. Everything else is planned on the days the
 * plan opens on. Time zone and currency come from the start place; the old pace is not asked.
 */
export function PlanCreate({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (plan: PlanView) => void;
}) {
  const { t } = useTranslation("travplan"),
    uid = useId(),
    [name, setName] = useState(""),
    [startDay, setStartDay] = useState(""),
    [endDay, setEndDay] = useState(""),
    [type, setType] = useState<TripType>("motorhome"),
    [travelers, setTravelers] = useState(2),
    [start, setStart] = useState<PlanPlace | null>(null),
    [budget, setBudget] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [made, setMade] = useState<PlanView | null>(null);
  const ready = !!name.trim() && !!startDay && !!endDay && endDay >= startDay;
  const message = (cause: unknown) => {
    const code = apiErrorMachineCode(cause);
    return t("errors." + (code ?? "unknown"), { defaultValue: t("errors.unknown") });
  };
  async function create() {
    setBusy(true);
    setError("");
    let plan = made;
    const currency = (start && currencyForCountry(start.country)) || "EUR";
    try {
      if (!plan) {
        plan = await travplanApi.create(name.trim(), {
          destination: start?.name ?? "",
          startDay,
          endDay,
          timezone: start?.zone ?? null,
          latitude: start?.lat ?? null,
          longitude: start?.lon ?? null,
          travelers,
          tripType: type,
          budget: parseAmount(budget),
          currency,
        });
        setMade(plan);
      }
      // Each write's answer is kept, so a retry continues from the latest revision and skips
      // what is already written instead of sending it again against a stale one.
      const write = async (operation: Parameters<typeof travplanApi.write>[1]) => {
        plan = await travplanApi.write(plan!, operation);
        setMade(plan);
      };
      if (type !== "other" && plan.state.shape !== "route")
        await write({
          type: "route_settings",
          shape: "route",
          vehicle:
            type === "motorhome"
              ? {
                  kind: "motorhome",
                  lengthM: null,
                  consumptionPer100: null,
                  fuelPrice: null,
                  fuelCurrency: null,
                }
              : null,
        });
      if (start && !plan.state.stations.length) {
        // Where it starts and where it ends: the days in between are filled on the plan.
        const from = newStation(start, 0),
          // The way home waits on the last day; nights added later go in before it.
          home = { ...newStation(start, 0), pinnedDay: endDay };
        await write({ type: "upsert", collection: "stations", value: entryRecord(from) });
        await write({ type: "upsert", collection: "stations", value: entryRecord(home) });
      }
      onCreated(plan);
    } catch (cause) {
      // The plan exists once `made` is set: a retry finishes it instead of creating a second one.
      setError(message(cause));
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} busy={busy} title={t("create.title.1")} maxWidth={640}>
      <div className="flex flex-col" style={{ gap: "var(--ts-space-lg)" }}>
        <Field label={t("create.name")} htmlFor={uid + "-name"}>
          <Input
            id={uid + "-name"}
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <DateRangeField
          fromLabel={t("fields.startDay")}
          toLabel={t("create.until")}
          from={startDay}
          to={endDay}
          quickPicks={[]}
          onChange={(range) => {
            setStartDay(range.from);
            setEndDay(range.to);
          }}
        />
        <div className="flex flex-col" style={{ gap: "var(--ts-space-sm)" }}>
          <span className="t-label" id={uid + "-type"}>
            {t("create.type.label")}
          </span>
          <div
            role="group"
            aria-labelledby={uid + "-type"}
            className="grid grid-cols-2 sm:grid-cols-4"
            style={{ gap: "var(--ts-space-sm)" }}
          >
            {TRIP_TYPES.map((k) => (
              <Button
                key={k}
                aria-pressed={type === k}
                variant={type === k ? "primary" : undefined}
                onClick={() => setType(k)}
                style={{ minHeight: 64 }}
              >
                {t("create.type." + k)}
              </Button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2" style={{ gap: "var(--ts-space-lg)" }}>
          <Field label={t("fields.travelers")} htmlFor={uid + "-n"}>
            <Input
              id={uid + "-n"}
              type="number"
              min={1}
              max={30}
              value={travelers}
              onChange={(e) => setTravelers(Math.max(1, Math.trunc(Number(e.target.value) || 1)))}
            />
          </Field>
          <Field label={t("create.budget")} htmlFor={uid + "-budget"}>
            <Input
              id={uid + "-budget"}
              type="number"
              min={0}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
            />
          </Field>
        </div>
        {type !== "other" && (
          <Field label={t("create.start")} htmlFor={uid + "-start"} hint={start?.name}>
            <PlacePicker label={t("create.startSearch")} onPick={setStart} />
          </Field>
        )}
        {error && (
          <PlanNotice tone="bad">
            {made ? t("create.partial", { reason: error }) : error}
          </PlanNotice>
        )}
        <PlanActions>
          <Button variant="primary" disabled={!ready || busy} onClick={() => void create()}>
            {busy ? t("saving") : t("create.finish")}
          </Button>
          <Button disabled={busy} onClick={onClose}>
            {t("cancel")}
          </Button>
        </PlanActions>
      </div>
    </Dialog>
  );
}
