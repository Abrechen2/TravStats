/**
 * The passport's published shape — split out of `./passport.ts` when the
 * passport grew its insights (forgejo passport-weltbilanz) and crossed the
 * 800-line limit. `./passport.ts` re-exports every name, so callers keep
 * importing from the passport.
 */
import type { Continent } from "../../utils/continents";
import type { CONTINENT_GROUPS } from "../../shared/passportContinents";
import type { CountryGroundTime, CountryTier, EvidenceKind } from "../../shared/countryEvidence";
import type { CountryVisitSource, PassportUnclearReason } from "./countryAnnotations";
import type { UnconfirmedTrackCountry } from "./trackEvidence";
import type { LodgingStamp } from "./lodgingStamp";
import type { CountryOverrideView, ExcludedCountry } from "./countryOverrides";
import type { PassportInsights } from "./passportInsights";

type PassportEvidence = EvidenceKind;

export type { PassportUnclearReason };

export interface PassportCountry {
  /** Earliest and latest attested day in scope, `YYYY-MM-DD`; absent on a manual-only row. */
  firstDate?: string | null;
  lastDate?: string | null;
  /** Trips whose days hold at least one attested day here. */
  trips?: number;
  /** "Am Boden gewesen" — every row is, by construction. */
  groundPresence: boolean;
  /** "Land besucht" (forgejo#299). The same value as `counted`. */
  visited: boolean;
  /**
   * Not visited, and the records cannot decide whether it was — shown as
   * "unklar" with `visitUncertainReasons`, never dropped and never upgraded.
   * False for a DECIDED connection (Qatar on MUC->DOH->HAN and back).
   */
  visitUncertain: boolean;
  /** Sorted, distinct; empty unless `visitUncertain`. */
  visitUncertainReasons: PassportUnclearReason[];
  /** Which domains prove the visit, in which years; empty unless `visited`. */
  visitSources: CountryVisitSource[];
  /** ISO-3166 alpha-2. What a client shows — never a flag: flags are political and age. */
  code: string;
  continent: Continent | null;
  /** Flights that began or ended here. See rule 2. */
  entries: number;
  firstYear: number | null;
  firstVisitedYear?: number | null;
  lastYear: number | null;
  /** The airports used here, first visit first. */
  airports: string[];
  /** A home airport of the user's is in this country. */
  isHome: boolean;
  /** First reached in the current calendar year. */
  isNew: boolean;
  /** The strongest KIND of record behind this country. See rule 5. */
  evidence: PassportEvidence;
  /** How strong that evidence is. See rule 6 and shared/countryEvidence.ts. */
  tier: CountryTier;
  /**
   * Every kind that contributed, alphabetical. A tier alone cannot answer "why
   * is this country in my passport", and that question is what found a wrongly
   * geocoded hotel in real data.
   */
  kinds: EvidenceKind[];
  /**
   * At least one contribution carried no date at all — an undated house, a
   * place ticked without a day, a flight with no departure time. Without this
   * a country that can never appear in any year's figures looks like a gap in
   * the data rather than a fact about it.
   */
  hasUndatedEvidence: boolean;
  /**
   * How many distinct calendar days any record places the traveller here, and
   * how long the longest measured spell on the ground was (spec §3.4b).
   *
   * Both stand BESIDE the tier and neither decides it: a duration is shown as
   * evidence, never used as a threshold. They are published so a reader can
   * judge a tier instead of taking it on trust — the same obligation §3.4 puts
   * on the records themselves.
   *
   * `groundTime` has three states because two would lie. A country proved only
   * by a hotel reports `notApplicable`, a country flown to once and never out of
   * reports `unknown`, and neither reports zero. See `CountryGroundTime`.
   *
   * Both figures count only ATTESTED days. A spell between two flights measures
   * the absence of a recorded departure, not presence, so it contributes its two
   * endpoint days and publishes minutes only while it spans at most one night
   * (`shared/countryEvidence.ts`). Without that, this account's home country
   * reported 2200 days present and 5.5 years on the ground — both literally
   * correct, both nonsense. A lodging stay is unaffected and still counts its
   * whole span: nothing about it was inferred.
   */
  daysPresent: number;
  groundTime: CountryGroundTime;
  /**
   * Does this country reach `summary.countries`? A `false` here is the ONLY
   * effect the threshold has: the row itself is always present.
   */
  counted: boolean;
  /**
   * How much of each OTHER kind of evidence stands behind the row (forgejo#78)
   * — `entries` and `airports` already say it for flights. Counted by the same
   * predicates the drill-down counts with (`./evidenceCountry.ts`), so a row
   * and its page cannot disagree. Plain counts; zero means none recorded.
   */
  portCalls: number;
  places: number;
  /**
   * The lodging stamp (forgejo#93): nights slept here and the town that stands
   * for them. Null when no house proves this country — `kinds` then holds no
   * `lodging` either. See `./lodgingStamp.ts` for what a zero means.
   */
  lodging: LodgingStamp | null;
  /** The user's verdict on this country (forgejo#308); null when there is none. */
  override: CountryOverrideView | null;
}

export interface PassportStamp {
  iata: string;
  country: string | null;
  /** First visit, ISO date. The client formats it — see rule 4. */
  date: string | null;
}

export interface Passport {
  summary: {
    /**
     * THE HEADLINE. Countries whose evidence reaches `countryThreshold` —
     * every country except the ones proved by a connection alone.
     *
     * Smaller than `countriesTotal`, and that gap is the point: the list stays
     * complete while the number states a rule.
     */
    countries: number;
    groundCountries: number;
    visitedCountries: number;
    /** Ground-presence countries whose visit the records cannot decide. */
    unclearCountries: number;
    /** Every row in `countries`, whatever its tier. What `byEvidence` sums to. */
    countriesTotal: number;
    /**
     * The number the rule BEFORE this feature gave: a country counted when a
     * flown flight touched one of its airports, whichever end. Every user's
     * headline moved when evidence tiers arrived (design §5), and a number
     * that changes without explanation reads as data loss — so the page says
     * "vorher 32, jetzt 35" once, with the real figures. Computed from the
     * rows so it can never drift from the list beside it.
     */
    legacyCountries: number;
    /**
     * Which tier `countries` counts from — the RESOLVED value for this user
     * (their override, else the instance default), not a constant.
     *
     * Published rather than assumed because it is now settable: a client that
     * hard-coded "visited" would explain the number with a rule that is not the
     * one that produced it.
     */
    countryThreshold: CountryTier;
    airports: number;
    entries: number;
    continentsVisited: number;
    continentsTotal: number;
    firstStampYear: number | null;
    newThisYear: number;
    /**
     * Countries per strongest evidence KIND — the source of "31 geflogen · 5
     * per hafen · 2 anders erreicht". Sums to `countriesTotal`, NOT to
     * `countries`: the split describes the whole list, the headline applies a
     * threshold to it.
     */
    byEvidence: Record<PassportEvidence, number>;
    /** Countries per evidence STRENGTH. Also sums to `countriesTotal`. */
    byTier: Record<CountryTier, number>;
  };
  countries: PassportCountry[];
  /** Raw location history, excluded from all country and presence figures. */
  unconfirmedCountries: UnconfirmedTrackCountry[];
  /** Countries the user excluded (forgejo#308): out of every set and total, listed to be undone. */
  excludedCountries: ExcludedCountry[];
  continents: Array<{ continent: Continent; visited: number; total: number }>;
  /**
   * How the rows are drawn. Presentation only: summary.continentsVisited counts
   * real continents, so reaching Antarctica moves the number even though it
   * shares a row with Africa.
   */
  groups: typeof CONTINENT_GROUPS;
  stamps: PassportStamp[];
  /** Days abroad, milestones and the rest of the page's story (passport-weltbilanz). */
  insights: PassportInsights;
}
