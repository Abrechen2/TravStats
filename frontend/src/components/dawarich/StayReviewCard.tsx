import DateField from "../../components/ui/DateField";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { dawarichStaysApi, type DawarichStay, type StayChoices } from "../../lib/api/dawarichStays";
import { toLocal } from "../../shared/time/zone";
import { useTranslation } from "../../hooks/useTranslation";
import { apiErrorMachineCode } from "../../lib/apiError";
import { Card } from "../ui/Card";
import StayIdentityPanel from "./StayIdentityPanel";
import TrackSectionPanel from "../inbox/track/TrackSectionPanel";
import { staySectionProps } from "../inbox/track/sectionProps";
import StopEvidenceBadge from "./StopEvidenceBadge";
import { stopEvidenceView } from "../../lib/stopEvidenceView";
import StayCalendarEvidence from "./StayCalendarEvidence";
import StayPluginCandidates from "./StayPluginCandidates";
import CustomerPicker from "./CustomerPicker";
import type { CustomerHit, StayPluginEvidence } from "../../lib/api/dawarichStays";
import StayTile, { type StayAnswer } from "./StayTile";
import { useUndoableAnswer } from "./useUndoableAnswer";
import StayChargingKind from "./StayChargingKind";
import { uncertaintyKey } from "../../lib/stayUncertainty";

type Purpose = "private" | "business" | "";

/**
 * How often an accept is asked again when the server says "try again" — it is
 * being published elsewhere, or the history moved under it — and how far apart.
 */
const RETRYABLE = new Set(["SUGGESTION_ACCEPT_IN_PROGRESS", "HISTORY_CHANGED"]);
const IN_PROGRESS_RETRIES = 4;
const IN_PROGRESS_DELAY_MS = 1500;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export default function StayReviewCard({
  row,
  choices,
  onDone,
}: {
  row: DawarichStay;
  choices: StayChoices;
  onDone: () => void;
}): JSX.Element {
  const { t } = useTranslation(["trips", "places", "purpose", "suggestionSources"]);
  const text = (key: string) => t(`trips:dawarichStays.${key}`);
  // A TravTrack finding (plan E4) names its source and explains itself; a
  // Dawarich one reads exactly as it always did.
  const travtrack = row.evidence.source === "travtrack";
  // The section of the history behind it — TravTrack findings only.
  const section = staySectionProps(row);
  // Mid-accept is still a question: a claim a crash left is taken over.
  const open = row.status === "pending" || row.status === "accepting";
  // An open question is a tile (owner, 2026-12-11); what it rests on and the form sit behind ⓘ.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const showDetails = !open || detailsOpen;
  // A place the owner confirmed as charging before leads, ahead of any plugin customer nearby.
  const learned = travtrack && open ? row.evidence.learnedKind : undefined;
  // A charger or rest area at a short stop preselects "charging" (owner, 2026-12-11).
  const charger = travtrack && open ? row.evidence.chargerNearby : undefined;
  const [name, setName] = useState(learned?.place.name ?? charger?.name ?? row.name ?? "");
  // Set once the user types or picks; a late identity answer never overwrites them.
  const [nameTouched, setNameTouched] = useState(false);
  const pickName = (picked: string) => {
    setNameTouched(true);
    setName(picked);
  };
  const [placeId, setPlaceId] = useState(learned?.place.id ?? row.placeId ?? "");
  // Charging is the owner's word: preset by the learner, sent only when it is said (or unsaid).
  const [charging, setCharging] = useState(!!(learned || charger));
  const [chargingTouched, setChargingTouched] = useState(false);
  // Another place than the learned charger: the preset belonged to that place, not to this stop.
  const leaveLearned = () => {
    if (!chargingTouched) setCharging(false);
  };
  const [tripId, setTripId] = useState(row.tripId ?? "");
  const [lat, setLat] = useState(String(learned?.place.lat ?? row.lat));
  const [lon, setLon] = useState(String(learned?.place.lon ?? row.lon));
  const [start, setStart] = useState(
    (row.times?.startAt?.local ?? toLocal(row.startAt, row.zone).local).slice(0, 16)
  );
  const [end, setEnd] = useState(
    (row.times?.endAt?.local ?? toLocal(row.endAt, row.zone).local).slice(0, 16)
  );
  // Starts with what the evidence suggests (a calendar rule); the user may change it.
  const [purpose, setPurpose] = useState<Purpose>(row.evidence.suggestedPurpose ?? "");
  // Sent only when there is something to say: a suggestion, or the user's own choice. An
  // untouched "Nicht festgelegt" must not clear the purpose of a visit that already exists.
  const [purposeTouched, setPurposeTouched] = useState(false);
  // The plugin suggestion taken over into the form; sent so the place keeps its reference.
  const [picked, setPicked] = useState<StayPluginEvidence | null>(null);
  const pickPlugin = (p: StayPluginEvidence) => {
    setPicked(p);
    setPlaceId("");
    leaveLearned();
    pickName(p.name);
    if (p.lat !== undefined && p.lon !== undefined) {
      setLat(String(p.lat));
      setLon(String(p.lon));
    }
    if (p.purpose) {
      setPurposeTouched(true);
      setPurpose(p.purpose);
    }
  };
  // A customer chosen from the picker that is already a place of the account but may not be in the
  // capped place list: it gets its own option so the select can show it.
  const [extraPlace, setExtraPlace] = useState<{ id: string; name: string } | null>(null);
  // What a chosen customer overwrote (position, purpose) comes back when the choice is replaced or
  // released — otherwise a later accept saves the previous customer's coordinates unseen.
  const [customerApplied, setCustomerApplied] = useState(false);
  const releaseCustomer = () => {
    setPicked(null);
    setPlaceId("");
    setExtraPlace(null);
    if (!customerApplied) return;
    setCustomerApplied(false);
    setLat(String(row.lat));
    setLon(String(row.lon));
    setPurpose(row.evidence.suggestedPurpose ?? "");
    setPurposeTouched(false);
  };
  const pickCustomer = (hit: CustomerHit) => {
    releaseCustomer();
    setCustomerApplied(true);
    if (hit.pluginRef) {
      const candidate = row.evidence.plugins?.find(
        (p) =>
          p.pluginId === hit.pluginRef!.pluginId && p.externalRef === hit.pluginRef!.externalRef
      );
      if (candidate) {
        pickPlugin(candidate);
        return;
      }
    }
    pickName(hit.name);
    if (hit.lat !== null && hit.lon !== null) {
      setLat(String(hit.lat));
      setLon(String(hit.lon));
    }
    if (hit.placeId) {
      setPlaceId(hit.placeId);
      setExtraPlace({ id: hit.placeId, name: hit.name });
    }
    if (hit.purpose) {
      setPurposeTouched(true);
      setPurpose(hit.purpose);
    }
  };
  // "Keiner": no customer; what was taken over is let go, the name stays for the owner to type.
  const pickNoCustomer = () => {
    releaseCustomer();
    pickName("");
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buildReview = (answer: StayAnswer | "form") => {
    const stopKind =
      answer === "form" ? charging : answer === "charging" ? true : (false as boolean);
    // "Ort" keeps the stop's own name: the charger's was only the charging preset.
    const own = answer === "place" && !nameTouched && !learned && charger ? row.name : name;
    return {
      name: own || choices.places.find((p) => p.id === placeId)?.name || "",
      placeId: placeId || null,
      tripId: tripId || null,
      lat: Number(lat),
      lon: Number(lon),
      startAt: { local: start },
      endAt: { local: end },
      ...(purposeTouched || row.evidence.suggestedPurpose ? { purpose: purpose || null } : {}),
      ...(stopKind
        ? { stopKind: "charging" as const }
        : chargingTouched || learned || charger
          ? { stopKind: null }
          : {}),
      ...(picked?.externalRef
        ? { pluginRef: { pluginId: picked.pluginId, externalRef: picked.externalRef } }
        : {}),
    };
  };
  const send = async (accept: boolean, review: ReturnType<typeof buildReview>) => {
    setBusy(true);
    setError(null);
    try {
      if (accept) {
        // Another tab or device is publishing this very accept (the answer will
        // be its visit, the replay), or the history moved under it: ask again quietly.
        for (let attempt = 0; ; attempt++) {
          try {
            await dawarichStaysApi.accept(row.id, review);
            break;
          } catch (e) {
            if (!RETRYABLE.has(apiErrorMachineCode(e) ?? "") || attempt >= IN_PROGRESS_RETRIES)
              throw e;
            await pause(IN_PROGRESS_DELAY_MS);
          }
        }
      } else await dawarichStaysApi.reject(row.id);
      onDone();
    } catch (e) {
      // A TravTrack finding that went with deleted history before the accept
      // reached it answers the stays route's code-less 404 (a missing row names
      // no provider). On a TravTrack card that 404 means the same as
      // SUGGESTION_NOT_FOUND; a Dawarich card reads it as before.
      const status = (e as { response?: { status?: number } } | undefined)?.response?.status;
      const code =
        apiErrorMachineCode(e) ?? (travtrack && status === 404 ? "SUGGESTION_NOT_FOUND" : null);
      setError(
        text(
          code === "DAWARICH_VISIT_TRIP_CONFLICT"
            ? "tripConflict"
            : code === "DAWARICH_INVALID_INTERVAL"
              ? "invalidInterval"
              : code === "TIME_AMBIGUOUS" || code === "LOCAL_TIME_NONEXISTENT"
                ? "ambiguousTime"
                : code === "EVIDENCE_INVALIDATED"
                  ? "evidenceInvalidated"
                  : code === "SUGGESTION_NOT_FOUND"
                    ? "suggestionGone"
                    : code === "EVIDENCE_UNVERIFIABLE"
                      ? "evidenceUnverifiable"
                      : code === "TRAVTRACK_DISABLED"
                        ? "travTrackDisabled"
                        : code === "SUGGESTION_ACCEPT_IN_PROGRESS"
                          ? "acceptInProgress"
                          : code === "HISTORY_CHANGED"
                            ? "historyChanged"
                            : "error"
        )
      );
      // The history behind it is gone: the finding is no longer a question.
      if (code === "EVIDENCE_INVALIDATED" || code === "SUGGESTION_NOT_FOUND") onDone();
    } finally {
      setBusy(false);
    }
  };
  const submit = (accept: boolean) => send(accept, buildReview("form"));
  const { pending, queue, undo } = useUndoableAnswer();
  const [asking, setAsking] = useState<StayAnswer | null>(null);
  // The picker's choice reaches the form through state; it is saved on the next render.
  const [customerChosen, setCustomerChosen] = useState(false);
  const hold = (answer: StayAnswer) => {
    const review = buildReview(answer);
    setError(null);
    setAsking(null);
    // A place needs a name; without one the form is where it is typed.
    if (answer !== "none" && !review.name.trim() && !review.placeId) {
      // The form is submitted later: it has to remember what was tapped.
      setCharging(answer === "charging");
      setChargingTouched(true);
      setDetailsOpen(true);
      return;
    }
    queue(t(`trips:dawarichStays.tile.${answer}`), () => void send(answer !== "none", review));
  };
  const latestHold = useRef(hold);
  latestHold.current = hold;
  useEffect(() => {
    if (!customerChosen) return;
    setCustomerChosen(false);
    latestHold.current("customer");
  }, [customerChosen]);
  const answerStay = (answer: StayAnswer) => {
    if (answer === "customer") {
      setDetailsOpen(false);
      setAsking((current) => (current === "customer" ? null : "customer"));
      return;
    }
    hold(answer);
  };
  const pluginList = (onPick: (p: StayPluginEvidence) => void) =>
    travtrack &&
    open &&
    (row.evidence.plugins?.length ||
      row.evidence.pluginsPending?.length ||
      row.evidence.pluginsAsked?.length) ? (
      <StayPluginCandidates
        stayId={row.id}
        plugins={row.evidence.plugins ?? []}
        pending={(row.evidence.pluginsPending?.length ?? 0) > 0}
        picked={picked ? `${picked.pluginId}:${picked.externalRef ?? picked.name}` : null}
        onPick={busy ? undefined : onPick}
      />
    ) : null;
  return (
    <Card data-stay-details={detailsOpen} style={{ padding: "var(--ts-space-lg)" }}>
      {open && (
        <StayTile
          row={row}
          title={name || row.name || text("unnamed")}
          preset={charging ? "charging" : placeId ? "place" : null}
          active={asking}
          busy={busy}
          detailsOpen={detailsOpen}
          onToggle={() => {
            // Looking closer takes the waiting answer back; the form may change it.
            undo();
            setAsking(null);
            setDetailsOpen((v) => !v);
          }}
          onAnswer={answerStay}
          pending={pending}
          tripName={choices.trips.find((trip) => trip.id === tripId)?.name ?? null}
          onUndo={undo}
        >
          {asking === "customer" && !detailsOpen && (
            <>
              {pluginList((plugin) => {
                pickPlugin(plugin);
                setCustomerChosen(true);
              })}
              <CustomerPicker
                startOpen
                stayId={row.id}
                disabled={busy}
                onPick={(hit) => {
                  pickCustomer(hit);
                  setCustomerChosen(true);
                }}
                onNone={() => {
                  pickNoCustomer();
                  setAsking(null);
                  setDetailsOpen(true);
                }}
                onFreeText={(free) => {
                  releaseCustomer();
                  pickName(free);
                  setCustomerChosen(true);
                }}
              />
            </>
          )}
        </StayTile>
      )}
      {showDetails && (
        <div data-testid={open ? "stay-details" : undefined}>
          {travtrack && <p className="t-caption">{text("source.travtrack")}</p>}
          {travtrack && row.beforeSourceSwitch && (
            <p className="t-caption">{text("beforeSourceSwitch")}</p>
          )}
          {row.evidence.kind === "market" && <p className="t-caption">{text("markets.venue")}</p>}
          {row.evidence.kind === "venue" && (
            <p className="t-caption">
              {text(`venues.types.${row.evidence.market?.venueType ?? "unknown"}`)}
            </p>
          )}
          {!open && <h3 className="t-heading-sm">{row.name || text("unnamed")}</h3>}
          <p className="t-body">
            {(
              row.times?.sourceStartAt?.local ?? toLocal(row.sourceStartAt, row.evidence.zone).local
            ).replace("T", " ")}{" "}
            –{" "}
            {(
              row.times?.sourceEndAt?.local ?? toLocal(row.sourceEndAt, row.evidence.zone).local
            ).replace("T", " ")}{" "}
            ({row.evidence.zone})
          </p>
          <p className="t-caption">
            {/* A finding read from a stop has no run of positions to count: its explanation says the minutes. */}
            {row.evidence.visit
              ? null
              : `${t("trips:dawarichStays.evidence", {
                  count: row.pointCount,
                  gap: row.evidence.maxGapMinutes,
                })} · `}
            {row.sourceLat.toFixed(5)}, {row.sourceLon.toFixed(5)}
          </p>
          {travtrack && row.evidence.explanation && (
            <p className="t-caption">
              {t(
                `trips:dawarichStays.explanation.${row.evidence.explanation.code}`,
                row.evidence.explanation.params
              )}
            </p>
          )}
          {row.evidence.visit?.brandMatches?.map((m) => (
            <p key={m.ruleId} className="t-caption" data-testid="stay-brand-match">
              {t("places:smartList.fitsList", { lists: m.listName })}
              {m.strength === "name" && ` · ${t("places:smartList.weaker")}`}
            </p>
          ))}
          {travtrack && <StopEvidenceBadge view={stopEvidenceView(row.evidence)} />}
          {row.evidence.calendar && (
            <StayCalendarEvidence evidence={row.evidence.calendar} zone={row.evidence.zone} />
          )}
          {travtrack && open && (
            <StayChargingKind
              learnedCount={learned?.count ?? null}
              checked={charging}
              disabled={busy}
              onChange={(v) => {
                setChargingTouched(true);
                setCharging(v);
              }}
            />
          )}
          {pluginList(pickPlugin)}
          {section && <TrackSectionPanel {...section} />}
          <StayIdentityPanel
            stayId={row.id}
            lat={row.lat}
            lon={row.lon}
            onPickName={open && !placeId && !busy ? pickName : undefined}
            onIdentity={(identity) => {
              // Prefill an empty, untouched name with a specific place — an address
              // or a nearby place, never just the photos' city. It sits in the field,
              // visible and editable, until the user accepts.
              const probable = identity.probable;
              if (!open || nameTouched || placeId || name) return;
              if (probable && probable.source !== "photos") setName(probable.name);
            }}
          />
          <ul className="list-disc pl-5 my-3">
            {row.evidence.uncertainties.map((reason) => (
              <li key={reason}>{text(`uncertainty.${uncertaintyKey(reason)}`)}</li>
            ))}
          </ul>
          {open && row.evidence.matchingVisitId && <p>{text("existingVisit")}</p>}
          <details>
            <summary>{text("provenance")}</summary>
            <p className="break-all">
              {travtrack ? "TravTrack" : "Dawarich"} · {row.id}
            </p>
            {row.evidence.market && (
              <div>
                <p>
                  {t(
                    `trips:dawarichStays.${row.evidence.kind === "venue" ? "venues" : "markets"}.interior`,
                    {
                      count: row.evidence.market.interiorPointCount,
                    }
                  )}
                </p>
                <ul>
                  {row.evidence.market.sourceUrls
                    .filter((url) =>
                      /^https:\/\/www\.openstreetmap\.org\/(node|way|relation)\/\d+$/.test(url)
                    )
                    .map((url) => (
                      <li key={url}>
                        <a
                          className="underline"
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {text(row.evidence.kind === "venue" ? "venues.source" : "markets.source")}
                        </a>
                      </li>
                    ))}
                </ul>
              </div>
            )}
            <p>
              {text("detected")}: {row.detectedAt}
            </p>
            {row.resolvedAt && (
              <p>
                {text("resolved")}: {row.resolvedAt}
              </p>
            )}
            {row.evidence.pointIds && (
              <p className="break-all">
                {text("points")}: {row.evidence.pointIds.join(", ")}
              </p>
            )}
          </details>
        </div>
      )}
      {open && !detailsOpen ? null : open ? (
        <form
          className="grid gap-3 mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(true);
          }}
        >
          {showDetails && (
            <>
              <label>
                {text("place")}
                <select
                  className="input"
                  value={placeId}
                  disabled={busy}
                  onChange={(e) => {
                    setPlaceId(e.target.value);
                    if (e.target.value !== learned?.place.id) leaveLearned();
                    const p = choices.places.find((p) => p.id === e.target.value);
                    if (p) {
                      setName(p.name);
                      setLat(String(p.lat));
                      setLon(String(p.lon));
                    }
                  }}
                >
                  <option value="">{text("newPlace")}</option>
                  {extraPlace && !choices.places.some((p) => p.id === extraPlace.id) && (
                    <option value={extraPlace.id}>{extraPlace.name}</option>
                  )}
                  {choices.places.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {open && (
                <CustomerPicker
                  stayId={row.id}
                  disabled={busy}
                  onPick={pickCustomer}
                  onNone={pickNoCustomer}
                  onFreeText={(free) => {
                    releaseCustomer();
                    pickName(free);
                  }}
                />
              )}
              <label>
                {text("name")}
                <input
                  className="input"
                  required
                  maxLength={200}
                  value={name}
                  disabled={busy || !!placeId}
                  onChange={(e) => pickName(e.target.value)}
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label>
                  {text("latitude")}
                  <input
                    className="input"
                    type="number"
                    min={-90}
                    max={90}
                    step="any"
                    required
                    disabled={busy || !!placeId}
                    value={lat}
                    onChange={(e) => setLat(e.target.value)}
                  />
                </label>
                <label>
                  {text("longitude")}
                  <input
                    className="input"
                    type="number"
                    min={-180}
                    max={180}
                    step="any"
                    required
                    disabled={busy || !!placeId}
                    value={lon}
                    onChange={(e) => setLon(e.target.value)}
                  />
                </label>
              </div>
              <p className="t-caption">{text("localTime")}</p>
              <label>
                {text("start")}
                <DateField
                  inline
                  className="input"
                  kind="datetime-local"
                  required
                  value={start}
                  disabled={busy}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label>
                {text("end")}
                <DateField
                  inline
                  className="input"
                  kind="datetime-local"
                  required
                  value={end}
                  disabled={busy}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
              <label>
                {t("purpose:field.legend")}
                <select
                  className="input"
                  value={purpose}
                  disabled={busy}
                  onChange={(e) => {
                    setPurposeTouched(true);
                    setPurpose(e.target.value as Purpose);
                  }}
                  data-testid="stay-purpose"
                >
                  <option value="">{t("purpose:field.unknown")}</option>
                  <option value="private">{t("purpose:field.private")}</option>
                  <option value="business">{t("purpose:field.business")}</option>
                </select>
              </label>
              {row.evidence.suggestedPurpose && (
                <p className="t-caption">
                  {t("suggestionSources:inbox.purposeSuggested", {
                    purpose: t(`purpose:field.${row.evidence.suggestedPurpose}`),
                  })}
                </p>
              )}
              <label>
                {text("trip")}
                <select
                  className="input"
                  value={tripId}
                  disabled={busy}
                  onChange={(e) => setTripId(e.target.value)}
                >
                  <option value="">{text("noTrip")}</option>
                  {choices.trips.map((trip) => (
                    <option key={trip.id} value={trip.id}>
                      {trip.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <div className="flex flex-wrap gap-3">
            <button className="btn-primary" disabled={busy} type="submit">
              {text("accept")}
            </button>
            <button
              className="btn-secondary"
              disabled={busy}
              type="button"
              onClick={() => void submit(false)}
            >
              {text("reject")}
            </button>
          </div>
        </form>
      ) : (
        <p className="mt-3">
          {text(`status.${row.status}`)} ·{" "}
          {(row.times?.startAt?.local ?? toLocal(row.startAt, row.zone).local).replace("T", " ")} –{" "}
          {(row.times?.endAt?.local ?? toLocal(row.endAt, row.zone).local).replace("T", " ")} (
          {row.zone})
          {row.visit && (
            <>
              {" "}
              ·{" "}
              <Link className="underline" to={`/places/${row.visit.placeId}`}>
                {text("openVisit")}
              </Link>
            </>
          )}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </Card>
  );
}
