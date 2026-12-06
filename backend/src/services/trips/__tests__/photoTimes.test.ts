import { photoTimes } from "../photoTimes";
import { workoutTimes } from "../workoutTimes";

describe("times of a photo and a workout", () => {
  it("reads a photo's instant on the clock of its own coordinates", () => {
    const t = photoTimes(new Date("2026-06-01T03:30:00Z"), 35.68, 139.69).takenAt;
    expect(t).toMatchObject({
      utc: "2026-06-01T03:30:00.000Z",
      zone: "Asia/Tokyo",
      offset: "+09:00",
      local: "2026-06-01T12:30:00",
      zoneSource: "stored",
    });
  });

  it("a photo with no position keeps the instant, labelled UTC (zone null), never a guessed zone", () => {
    const t = photoTimes("2026-06-01T03:30:00Z", null, null).takenAt;
    expect(t).toMatchObject({ zone: null, offset: "+00:00", local: "2026-06-01T03:30:00" });
    expect(t?.zoneSource).toBeNull();
  });

  it("a photo with no instant has no takenAt", () => {
    expect(photoTimes(null, 1, 1).takenAt).toBeNull();
    expect(photoTimes("not a date", 1, 1).takenAt).toBeNull();
  });

  it("a workout starts on its first vertex's clock; an untimed recording is day-precise", () => {
    const zones = new Map([["a", "Pacific/Kiritimati"]]);
    const timed = workoutTimes({ id: "a", startedAt: new Date("2026-06-01T10:00:00Z") }, zones);
    expect(timed.startedAt).toMatchObject({
      zone: "Pacific/Kiritimati",
      local: "2026-06-02T00:00:00",
    });
    const untimed = workoutTimes(
      { id: "b", startedAt: new Date("2026-06-01T00:00:00Z"), timesKnown: false },
      zones
    );
    expect(untimed.startedAt).toMatchObject({ zone: null, precision: "day" });
    expect(workoutTimes(null, zones).startedAt).toBeNull();
  });
});
