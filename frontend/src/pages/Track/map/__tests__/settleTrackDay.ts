import { act } from "@testing-library/react";

/**
 * Lets the requests a track view starts with (the day, last-seen, legs) resolve inside act()
 * before a test asserts. The map stub renders before they land, and asserting at that moment
 * measured an intermediate render: on a slow CI runner the late update tripped the act() guard,
 * a different test case each run (TrackMapView.legs, .docked; 2026-12-05/06).
 */
export async function settleTrackDay(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
