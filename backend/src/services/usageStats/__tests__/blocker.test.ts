import { usageStatsBlockedReason } from "../blocker";

const prod = { NODE_ENV: "production", DATABASE_URL: "postgresql://u:p@db:5432/flights" };

describe("usageStatsBlockedReason", () => {
  it("lets a consented production build with a real version send", () => {
    expect(usageStatsBlockedReason(prod, "2.8.0")).toBeNull();
    expect(usageStatsBlockedReason(prod, "2.8.0-rc.47")).toBeNull();
  });

  it("blocks test pings: the jest environment never reports as a fresh install", () => {
    expect(usageStatsBlockedReason({ ...prod, NODE_ENV: "test" }, "2.8.0")).not.toBeNull();
    expect(usageStatsBlockedReason({ ...prod, JEST_WORKER_ID: "1" }, "2.8.0")).not.toBeNull();
  });

  it("blocks development, dev/unknown builds, the kill-switch and scratch databases", () => {
    expect(usageStatsBlockedReason({ ...prod, NODE_ENV: "development" }, "2.8.0")).not.toBeNull();
    expect(usageStatsBlockedReason(prod, "0.0.0-dev")).not.toBeNull();
    expect(usageStatsBlockedReason(prod, "unknown")).not.toBeNull();
    expect(
      usageStatsBlockedReason({ ...prod, TRAVSTATS_DISABLE_USAGE_STATS: "1" }, "2.8.0")
    ).not.toBeNull();
    for (const db of ["usagestats_test", "flights_dev", "travstats_e2e"]) {
      const url = `postgresql://u:p@db:5432/${db}`;
      expect(usageStatsBlockedReason({ ...prod, DATABASE_URL: url }, "2.8.0")).not.toBeNull();
    }
  });
});
