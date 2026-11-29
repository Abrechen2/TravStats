import { useState, type JSX } from "react";
import { useTranslation } from "../../../hooks/useTranslation";
import {
  travTrackPlacesApi,
  type GeocodeCandidate,
  type PlaceGeocodeAnswer,
} from "../../../lib/api/travtrackPlaces";
import { logger } from "../../../lib/logger";
import Button from "../../ui/Button";
import { Field, Input } from "../../ui/Field";
import InlineError from "../../ui/InlineError";

const NS = "settings:tt.places.address";

type Search =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "answer"; answer: PlaceGeocodeAnswer }
  | { kind: "failed" };

/**
 * A fixed place's address (spec 2026-11-29-time-at-places): the text goes
 * through the server's geocoder; one hit is taken, several far apart ask the
 * user to pick, and a failed geocoder says so instead of "nothing found".
 */
export default function AddressPicker({
  selected,
  onSelect,
}: {
  selected: GeocodeCandidate | null;
  onSelect: (candidate: GeocodeCandidate | null) => void;
}): JSX.Element {
  const { t, i18n } = useTranslation(["settings"]);
  const [query, setQuery] = useState(selected?.address ?? "");
  const [search, setSearch] = useState<Search>({ kind: "idle" });

  const run = async (): Promise<void> => {
    const q = query.trim();
    if (q.length < 3) return;
    setSearch({ kind: "busy" });
    onSelect(null);
    try {
      const answer = await travTrackPlacesApi.geocode(q, i18n.language.slice(0, 2));
      setSearch({ kind: "answer", answer });
      if (answer.status === "single") onSelect(answer.candidates[0]);
      if (answer.status === "unavailable") logger.warn("Fixed place: the geocoder is unavailable");
    } catch (err: unknown) {
      logger.warn("Fixed place: the address search failed", err);
      setSearch({ kind: "failed" });
    }
  };

  const answer = search.kind === "answer" ? search.answer : null;
  return (
    <div className="flex flex-col" style={{ gap: "var(--ts-space-xs)" }}>
      <Field label={t(`${NS}.label`)} htmlFor="tt-place-address" hint={t(`${NS}.hint`)}>
        <div className="flex" style={{ gap: "var(--ts-space-xs)" }}>
          <Input
            id="tt-place-address"
            value={query}
            maxLength={200}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void run();
              }
            }}
          />
          <Button
            disabled={query.trim().length < 3 || search.kind === "busy"}
            onClick={() => void run()}
          >
            {search.kind === "busy" ? t(`${NS}.searching`) : t(`${NS}.search`)}
          </Button>
        </div>
      </Field>
      {answer?.status === "ambiguous" ? (
        <fieldset
          className="flex flex-col"
          style={{ gap: "var(--ts-space-xs)", border: 0, padding: 0 }}
        >
          <legend className="t-caption">{t(`${NS}.pick`)}</legend>
          {answer.candidates.map((c) => (
            <label
              key={`${c.lat},${c.lon}`}
              className="flex items-start t-body"
              style={{ gap: "var(--ts-space-sm)" }}
            >
              <input
                type="radio"
                name="tt-place-candidate"
                checked={selected?.lat === c.lat && selected?.lon === c.lon}
                onChange={() => onSelect(c)}
              />
              <span>{c.address}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {answer?.status === "none" ? <InlineError>{t(`${NS}.none`)}</InlineError> : null}
      {answer?.status === "unavailable" || search.kind === "failed" ? (
        <InlineError>{t(`${NS}.unavailable`)}</InlineError>
      ) : null}
      {selected ? (
        <p
          className="t-caption"
          role="status"
          style={{ margin: 0 }}
          data-testid="tt-place-address-picked"
        >
          {t(`${NS}.picked`, { address: selected.address })}
        </p>
      ) : null}
    </div>
  );
}
