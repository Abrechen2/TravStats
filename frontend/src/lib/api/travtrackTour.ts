import { api } from "./client";
import type { RoadtripVehicle } from "../../shared/tour/roadtrip";

/** "Tour aus Track" (spec 2026-12-03-tour-from-track, server 2.8.0-rc.66). */

export interface TrackSpanMs {
  fromMs: number;
  untilMs: number;
}

export interface TourSuggestion {
  zone: string;
  span: TrackSpanMs | null;
  source: "home" | "standstill" | "day" | null;
  outings: (TrackSpanMs & { farthestKm: number })[];
  home: boolean;
  /** A privacy zone covers home: the line starts and ends at its edge. */
  privacyCut: boolean;
  vehicleHint: "motorcycle" | null;
  kind: "tour" | "roadtrip" | null;
}

export type TourSuggestQuery = { day: string; aroundMs?: number } | { fromMs: number; toHome: "1" };

export interface TourFromTrackInput extends TrackSpanMs {
  name: string;
  vehicle: RoadtripVehicle;
}

export interface TourFromTrackResult {
  route: { id: string; kind: "tour" | "roadtrip" };
  kind: "tour" | "roadtrip";
  legMode: string | null;
}

export const travTrackTourApi = {
  suggest: async (query: TourSuggestQuery): Promise<TourSuggestion> =>
    (await api.get<TourSuggestion>("/travtrack/tour-from-track/suggest", { params: query })).data,
  create: async (input: TourFromTrackInput): Promise<TourFromTrackResult> =>
    (await api.post<TourFromTrackResult>("/travtrack/tour-from-track", input)).data,
};
