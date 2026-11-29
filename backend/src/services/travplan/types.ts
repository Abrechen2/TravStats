/**
 * Travel planning contract v2. No planned record is travel evidence.
 *
 * Mirrored byte for byte at `frontend/src/types/travplan.ts` (and back):
 * change both together. The frontend used to import this file across the
 * tree boundary, which the Docker build had to copy into the frontend stage;
 * `travplanTypesMirror.test.ts` holds the two copies equal instead.
 */
export type PlanKind =
  | "activity"
  | "flight"
  | "hotel"
  | "rail"
  | "bus"
  | "ferry"
  | "cruise"
  | "rental"
  | "transfer"
  | "free";
export interface PlanItem {
  id: string;
  title: string;
  kind: PlanKind;
  day: string | null;
  time: string | null;
  duration: number | null;
  timezone: string | null;
  place: string;
  note: string;
  booked: boolean;
  bookingId: string | null;
  stationId: string | null;
  execution: "unconfirmed" | "confirmed" | "skipped" | "cancelled";
  source: {
    kind: string;
    id: string;
    version?: string;
    bookingVersion?: string;
    auxId?: string;
    auxVersion?: string;
    createdAux?: boolean;
  } | null;
}
export interface PlanIdea {
  id: string;
  title: string;
  category: string;
  priority: "must" | "optional" | "maybe";
  note: string;
  itemId: string | null;
}
export interface PlanBooking {
  actualBookingId?: string | null;
  priceGroupId?: string | null;
  id: string;
  kind: PlanKind;
  title: string;
  reference: string | null;
  provider: string;
  day: string | null;
  endDay: string | null;
  time: string | null;
  timezone: string | null;
  arrivalDay?: string | null;
  arrivalTime?: string | null;
  arrivalTimezone?: string | null;
  originPlace?: string;
  overnight?: boolean;
  amount: number | null;
  paid: number;
  currency: string;
  place: string;
  city?: string;
  country?: string;
  address?: string;
  documentIds: string[];
  source: string;
  details: Record<string, unknown>;
  placeholder: boolean;
  estimate: { amount: number; currency: string } | null;
  stageId: string | null;
}
export interface PlanTransfer {
  id: string;
  fromId: string;
  toId: string;
  status: "open" | "organized" | "conscious";
  mode: string;
  note: string;
  duration: number | null;
  buffer: number;
  fingerprint: string | null;
}
export interface PlanPacking {
  id: string;
  label: string;
  category: string;
  quantity: number;
  packed: boolean;
  scope: "personal" | "shared";
  note: string;
  manual: boolean;
  /** Personal: whose it is (null = the owner's). Shared: who brings it (null = nobody yet). */
  ownerMemberId: string | null;
}
export interface PlanMemberNote {
  memberId: string;
  text: string;
}
export interface PlanTask {
  id: string;
  title: string;
  due: string | null;
  done: boolean;
}
export interface PlanCost {
  id: string;
  title: string;
  amount: number | null;
  currency: string;
  paid: number;
  kind: "estimate" | "booked";
  /** Members the cost is split between; empty = not split. */
  splitMemberIds: string[];
}
export interface PlanDecision {
  id: string;
  fingerprint: string;
  choice: "conscious" | "dismissed";
  decidedAt: string;
}
export interface PlanForecast {
  latitude: number;
  longitude: number;
  timezone: string;
  source: string;
  fetchedAt: string;
  days: {
    day: string;
    min: number | null;
    max: number | null;
    rainProbability: number | null;
    wind: number | null;
  }[];
}
export interface PlanPlace {
  name: string;
  lat: number;
  lon: number;
  country: string | null;
  zone: string | null;
  ref: { kind: "port" | "geo" | "place"; id: string } | null;
}
export interface PlanNightCandidate {
  id: string;
  title: string;
  place: PlanPlace | null;
  url: string | null;
  note: string;
}
export type PlanNight =
  | { kind: "booked"; bookingId: string }
  | { kind: "idea"; candidates: PlanNightCandidate[] }
  | { kind: "pitch" }
  | { kind: "spontaneous" }
  | { kind: "onboard" };
/** Array order is route order. */
export interface PlanStation {
  id: string;
  title: string;
  place: PlanPlace;
  nights: number;
  pinnedDay: string | null;
  night: PlanNight;
  note: string;
}
export interface PlanStage {
  id: string;
  fromStationId: string;
  toStationId: string;
  mode: "drive" | "ferry" | "rail" | "flight" | "other";
  departDay: string | null;
  departTime: string | null;
  durationMinutes: number | null;
  distanceKm: number | null;
  metricsSource: "routed" | "straight" | "user" | "booking" | null;
  fallbackReason: string | null;
  bookingId: string | null;
  overnight: boolean;
  note: string;
}
export interface PlanVariant {
  id: string;
  name: string;
  stations: PlanStation[];
  stages: PlanStage[];
}
export interface PlanVehicle {
  kind: "motorhome" | "campervan" | "caravan" | "car" | "motorcycle" | "bicycle" | "other";
  lengthM: number | null;
  consumptionPer100: number | null;
  fuelPrice: number | null;
  fuelCurrency: string | null;
  /** Daily driving limits; either, both or neither. A long drive is split by the lower one. */
  maxDriveMinutesPerDay?: number | null;
  maxDriveKmPerDay?: number | null;
}
export interface PlanStationWeather {
  stationId: string;
  kind: "forecast" | "climate";
  source: string;
  fetchedAt: string;
  window: string | null;
  days: {
    day: string;
    min: number | null;
    max: number | null;
    rainProbability: number | null;
    precipitationMm: number | null;
  }[];
}
/** A station handed over to the logbook; `created` is what the plan itself wrote (spec §5.9). */
export interface PlanStationLink {
  stationId: string;
  tripStopId: string;
  created: { kind: "stop" | "stay" | "lodging" | "ferry"; id: string; version: string }[];
}
export interface PlanState {
  version: 2;
  shape: "stay" | "route";
  creationHash?: string | null;
  destination: string;
  startDay: string | null;
  endDay: string | null;
  timezone: string | null;
  latitude: number | null;
  longitude: number | null;
  travelers: number;
  pace: "relaxed" | "balanced" | "busy";
  budget: number | null;
  currency: string;
  freeDays: string[];
  openNights: string[];
  status: "planning" | "ready" | "archived";
  handoverRevision: number | null;
  ai: { enabled: boolean; policy: "local_only" | "cloud_allowed" };
  packingProfile: { washing: "unknown" | "yes" | "no"; luggage: "unknown" | "cabin" | "checked" };
  tripType: "motorhome" | "flight_hotel" | "cruise" | "other" | null;
  items: PlanItem[];
  ideas: PlanIdea[];
  bookings: PlanBooking[];
  transfers: PlanTransfer[];
  packing: PlanPacking[];
  tasks: PlanTask[];
  costs: PlanCost[];
  memberNotes: PlanMemberNote[];
  decisions: PlanDecision[];
  forecast: PlanForecast | null;
  stations: PlanStation[];
  stages: PlanStage[];
  variants: PlanVariant[];
  activeVariantName: string;
  vehicle: PlanVehicle | null;
  roadtripId: string | null;
  stationLinks: PlanStationLink[];
  stationWeather: PlanStationWeather[];
}
export interface PlanFinding {
  id: string;
  fingerprint: string;
  code: string;
  severity: "info" | "attention";
  section: string;
  params: Record<string, string | number>;
}
export interface PlanBudget {
  currency: string;
  booked: number;
  estimates: number;
  paid: number;
  due: number | null;
  total: number;
  remaining: number | null;
  unknown: number;
  otherCurrencies: string[];
}
export interface PlanProposal {
  id: string;
  baseRevision: number;
  status: string;
  provider: string;
  model: string;
  expiresAt: string;
  content: {
    summary: string;
    ideas?: { title: string; note: string; category: string }[];
    assumptions: string[];
    changes: { id: string; day: string | null; time: string | null; reason: string }[];
  };
}
/**
 * A suggestion, never a station: the user confirms each stop. Positions lie on
 * the straight line between the two stations (a router gives no waypoints
 * here), so they are `approximate` — a place to look near, not a road.
 */
export interface DriveSplit {
  stageId: string;
  /** Days the drive takes at the vehicle's limit, at least 2. */
  days: number;
  /** One entry per day; `minutes` / `km` are null when the stage does not carry that figure. */
  legs: { minutes: number | null; km: number | null }[];
  /** The overnight stops between the days, in driving order (`days - 1` of them). */
  stops: { lat: number; lon: number; afterMinutes: number | null; afterKm: number | null }[];
  approximate: true;
}
export interface RouteSchedule {
  /** `assumed`: the day rests on a drive without a duration taken to arrive the day it left. */
  stations: {
    stationId: string;
    arriveDay: string | null;
    departDay: string | null;
    assumed?: boolean;
  }[];
  /** `assumed`: a drive without a duration, taken to arrive the day it left. */
  stages: {
    stageId: string;
    departDay: string | null;
    arriveDay: string | null;
    assumed?: boolean;
  }[];
  lastDay: string | null;
  /** Drives longer than the vehicle's daily limit, with suggested overnight stops. */
  splits?: DriveSplit[];
  conflicts: { kind: "anchor_shift"; anchorId: string; plannedDay: string; requiredDay: string }[];
  /** Consecutive stations no stage connects; the days after one stay unknown. */
  unresolved: { fromStationId: string; toStationId: string }[];
}
export interface VariantComparison {
  /** `null` for the active route, which has no variant id. */
  id: string | null;
  name: string;
  active: boolean;
  driveKm: number | null;
  driveDays: number;
  destinationNights: number;
  stageCosts: { amount: number; currency: string } | null;
  fuel: { amount: number; currency: string } | null;
  unknownCosts: number;
  /** Stages that join no consecutive stations (left over from a reorder); never summed. */
  obsoleteStageIds: string[];
}
export interface PlanView {
  /** Rev of the trip's packing list as drawn in `state.packing` (forgejo#398). */
  packingRev?: number;
  id: string;
  tripId: string;
  name: string;
  revision: number;
  state: PlanState;
  findings: PlanFinding[];
  budget: PlanBudget;
  schedule?: RouteSchedule;
  variants?: VariantComparison[];
  lastMutationId?: string;
  /** Who made the latest change (spec §6.3). Absent on a plan nobody but its owner has edited. */
  lastMutation?: PlanLastMutation;
  /** The principal this view was drawn for; personal parts of other members are left out. */
  self?: PlanSelf;
  /** Set on the answer to a handover: how each member's linked copy went (spec §6.4). */
  memberShares?: PlanMemberShare[];
}
export interface PlanSelf {
  memberId: string;
  kind: "owner" | "local" | "remote";
  isOwner: boolean;
}
export interface PlanLastMutation {
  id: string;
  actor: { memberId: string; displayName: string } | null;
  createdAt: string;
  /** `<operation type>` or `<operation type>:<collection>`; the client words it. */
  summary: string;
}
export interface PlanMemberShare {
  memberId: string;
  displayName: string;
  ok: boolean;
  /** Machine code of the refusal when `ok` is false. */
  code?: string;
}
export interface PlanMember {
  id: string;
  kind: "owner" | "local" | "remote";
  displayName: string;
  username: string | null;
  role: "owner" | "editor";
  status: "invited" | "active" | "left" | "revoked";
  createdAt: string;
  /** When the invitation was answered; null while open. */
  decidedAt: string | null;
  /** True once the linked copy of the trip reached this member's logbook. */
  shared: boolean;
}
export interface PlanNotice {
  id: string;
  actorName: string;
  summary: string;
  createdAt: string;
}
/** `GET /trips/:tripId/plan/collab`. */
export interface PlanCollab {
  self: PlanSelf;
  members: PlanMember[];
  notices: PlanNotice[];
}
export type PlanCollection =
  | "items"
  | "ideas"
  | "bookings"
  | "transfers"
  | "packing"
  | "tasks"
  | "costs"
  | "stations"
  | "stages";
export type PlanOperation =
  | { type: "refresh_existing" }
  | { type: "link_actual"; id: string; sourceId: string }
  | {
      type: "settings";
      values: Partial<
        Pick<
          PlanState,
          | "destination"
          | "startDay"
          | "endDay"
          | "timezone"
          | "latitude"
          | "longitude"
          | "travelers"
          | "pace"
          | "budget"
          | "currency"
          | "freeDays"
          | "openNights"
          | "ai"
          | "packingProfile"
          | "tripType"
        >
      >;
      name?: string;
    }
  | { type: "upsert"; collection: PlanCollection; value: Record<string, unknown> }
  | { type: "remove"; collection: PlanCollection; id: string }
  | { type: "route_settings"; shape?: PlanState["shape"]; vehicle?: PlanVehicle | null }
  | { type: "move_station"; id: string; toIndex: number }
  | {
      type: "stage_metrics";
      stageId: string;
      mode: PlanStage["mode"];
      distanceKm: number | null;
      durationMinutes: number | null;
      metricsSource: PlanStage["metricsSource"];
      fallbackReason: string | null;
      fromCoord: { lat: number; lon: number };
      toCoord: { lat: number; lon: number };
    }
  | { type: "create_variant"; name: string; copyActive: boolean }
  | { type: "activate_variant"; variantId: string }
  | { type: "remove_variant"; variantId: string }
  | { type: "rename_variant"; variantId: string; name: string }
  | { type: "station_night"; stationId: string; night: PlanNight; place?: PlanPlace }
  | { type: "replace_placeholder"; placeholderId: string; value: Record<string, unknown> }
  | { type: "decision"; value: PlanDecision }
  | {
      type: "assign_idea";
      ideaId: string;
      day: string | null;
      time: string | null;
      duration: number | null;
    }
  | { type: "handover" }
  | { type: "member_note"; text: string }
  | { type: "station_handover"; stationId: string }
  | { type: "station_withdraw"; stationId: string }
  | { type: "execution"; id: string; execution: PlanItem["execution"] }
  | { type: "undo"; mutationId: string }
  | { type: "proposal"; proposalId: string }
  /** 1 to 10 plain edits applied as one step: one revision, one receipt, one undo. */
  | { type: "batch"; operations: PlanOperation[] };
export interface PlaceholderMatch {
  bookingId: string;
  score: number;
  variant: "active" | "inactive";
  reasons: ("kind" | "endpoints" | "day" | "nights")[];
  differences: {
    field: string;
    plan: string | null;
    booking: string | null;
    change: "changed" | "new";
  }[];
}
export interface PlanWrite {
  clientRef: string;
  baseRevision: number;
  /** The `packingRev` the client drew; a packing change on a list that moved on is refused. */
  basePackingRev?: number;
  operation: PlanOperation;
}

/** The plan list carries no notes, documents or full itinerary payload. */
export interface PlanSummary {
  id: string;
  tripId: string;
  name: string;
  revision: number;
  destination: string;
  startDay: string | null;
  endDay: string | null;
  status: PlanState["status"];
  ideasCount: number;
  bookingsCount: number;
  shape: PlanState["shape"];
  /** Route plans only; 0 on a stay plan. */
  stationsCount: number;
  stagesCount: number;
  /** The caller's part: absent = the owner (an older server). */
  role?: "owner" | "editor";
  /** Display name of the owner when the plan is somebody else's. */
  ownerName?: string | null;
}
