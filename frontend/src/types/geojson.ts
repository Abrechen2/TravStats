/** The /geo flight features the maps draw, split out of `index.ts` to keep it under the file-size limit. */

export interface GeoJSONFeature {
  type: "Feature";
  properties: {
    id: string;
    airline: string;
    flightNumber: string;
    callsign?: string;
    aircraft?: string;
    departureAirport: {
      icao?: string;
      iata?: string;
      name?: string;
      /** ISO 3166-1 alpha-2 country code (from /geo enrichment) — drives
       *  the flag in the map overlays. */
      country?: string | null;
      /** City the airport serves (from /geo enrichment). */
      city?: string | null;
      lat?: number;
      lon?: number;
    };
    arrivalAirport: {
      icao?: string;
      iata?: string;
      name?: string;
      country?: string | null;
      city?: string | null;
      lat?: number;
      lon?: number;
    };
    departureTime: string | null;
    arrivalTime: string | null;
    status: string;
    /** Trip this flight belongs to, if any. Exposed by the /geo endpoint
     *  so cross-domain journey mode can group flights + cruises by trip. */
    tripId?: string | null;
    category?: "business" | "private" | "vacation";
    tags?: string[];
    price?: number;
    /** ISO 4217 alpha-3 code (EUR, USD, GBP, CHF, INR, JPY, …). */
    currency?: string;
    taxes?: number;
    fees?: number;
    distance: number;
    /**
     * Carried by the SELECTED row rather than by /geo: the endpoint does not
     * send these three, but the card shows them for a selection, which always
     * has the store row beside it (`withSelectedFlights`). Optional because a
     * feature the map merely draws has none.
     */
    co2Kg?: number;
    seatClass?: string;
    durationMinutes?: number;
    /** Recorded track (forgejo#312) as `FlightTrackPieces`, merged in only while the map option is on. */
    recordedTrack?: Record<"solid" | "gaps", Array<Array<[number, number]>>>;
  };
  geometry: {
    type: "LineString";
    coordinates: [number, number][];
  };
}

export interface GeoJSONFeatureCollection {
  type: "FeatureCollection";
  features: GeoJSONFeature[];
}
