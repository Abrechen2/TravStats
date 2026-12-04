/**
 * The error codes of TravTrack, the own location history (TravTrack plan,
 * phase 2). Part of `ApiErrorCode` through `LocationProviderApiErrorCode`, kept
 * here so that list stays readable. The `LOCATION_ZONE_*` spellings are the
 * ones the Companion already reads (they were first written for the archived
 * `/location/zones`).
 */
export type TravTrackApiErrorCode =
  | "TRAVTRACK_DISABLED" // the instance does not capture or show TravTrack now (403)
  | "TRAVTRACK_DEVICE_REQUIRED" // positions come from a paired device only (403)
  | "TRAVTRACK_NOT_ACTIVE" // this account's location provider is not a working TravTrack (403/409)
  | "LOCATION_ZONE_HOLDS_POINTS" // a new or grown zone would delete stored points: ask first (409)
  | "LOCATION_ZONE_LIMIT" // the account holds the most privacy zones there may be (409)
  | "LOCATION_ZONE_NOT_FOUND" // no such zone of this account (404)
  | "TRACK_SOURCE_NOT_AVAILABLE" // ?source= names a source holding nothing for the entry (404)
  | "TRAVTRACK_EXPORT_TOO_LONG" // an export covers at most 366 days (400)
  | "TRAVTRACK_EXPLORED_ZOOM_IN" // more explored cells in the box than one answer carries (400)
  | "TRAVTRACK_EXPLORED_UNAVAILABLE" // the account's privacy zones cover too much for the explored map (409)
  | "TRAVTRACK_EXPLORED_PREPARING" // the explored map's zone raster is still being built in the background (409)
  | "TRAVTRACK_ROUTE_EMPTY" // a route snapshot was asked for, but nothing of the trip may be shown (409)
  | "TRAVTRACK_ROUTE_BUILD_RATE_LIMITED" // too many route snapshot builds by this account just now (429)
  | "TRAVTRACK_SHARE_BUSY" // the pending route row was removed before each of three builds (a failed share, a revoke); try again (409)
  | "TRAVTRACK_SHARE_REVOKED" // the route was revoked while a share was building it; nothing was stored (409)
  | "SHARED_ROUTE_NOT_FOUND" // no member of this shared trip shares its route with the reader (404)
  | "TRAVTRACK_RANGE_TOO_LONG" // a range read covers at most 400 days (400)
  | "TRAVTRACK_POINT_NOT_FOUND" // no such point of this account (404)
  | "TRAVTRACK_FLIGHT_NOT_FOUND" // no such flight of this account (404)
  | "TRAVTRACK_PHOTO_WINDOW_TOO_LONG" // a photo window covers at most 7 days (400)
  | "TRAVTRACK_LEG_INVALID" // a leg mode correction names a bad span or mode (400)
  | "TRAVTRACK_LEG_NOT_FOUND" // no leg lies under the corrected span (404)
  | "TRAVTRACK_STOP_INVALID" // a stop place request names a bad span, position or name (400)
  | "TRAVTRACK_STOP_NOT_FOUND" // no stop lies under the span (404)
  | "TRAVTRACK_PLACE_NOT_FOUND" // no such fixed place of this account (404)
  | "TRAVTRACK_HOME_IS_DERIVED" // home is the home setting's: it is neither created nor deleted here (400)
  | "TRAVTRACK_DAY_NO_POINTS" // the day holds no points, so there is no source to choose (404)
  | "TRAVTRACK_SOURCE_NOT_ON_DAY" // the chosen source holds no points on that day (400)
  | "TRAVTRACK_ROADTRIP_PREVIEW_FAILED" // no roadtrip can be built from the span; `reason` says why (400/422)
  | "TRAVTRACK_TOUR_SUGGEST_FAILED" // no tour span can be read for "Tour aus Track"; `reason` says why (422)
  | "TOUR_FROM_TRACK_OVERLAP"; // a tour or roadtrip already holds the recorded span; `routeId`, `kind` name it (409)
