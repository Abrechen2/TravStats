import { create } from "zustand";

/**
 * "Tour von hier" (spec 2026-12-03-tour-from-track, entry B): the start the
 * first tap set on a stop or a leg, until the second tap names the end. Page
 * state only — never persisted, a reload starts over.
 */
interface TourPickState {
  startMs: number | null;
  setStart: (ms: number) => void;
  clear: () => void;
}

export const useTourPickStore = create<TourPickState>((set) => ({
  startMs: null,
  setStart: (ms) => set({ startMs: ms }),
  clear: () => set({ startMs: null }),
}));
