import { prisma } from "../../../db";
import { collapseCountryDays } from "../../countryDays/distinct";
import { COUNTRY_DAY_REDUCER_VERSION } from "../../dawarich/countryDaySweep";
import { setLocationProvider } from "../../locationProvider/provider";
import { projectTravTrackCountryDays } from "../countryProjection";
import { markTravTrackDaysDirty } from "../dirtyDays";
import { makeUser, storePoint, wipeTravTrack } from "./fixtures";
import { travTrackSwitches } from "./switches";

/**
 * ADR 0004 §7, owner decision 4: `CountryDay` counts travel-local days from the account's cutover,
 * UTC days before it. The seam holds one row per cut and every instant lies in exactly one row
 * (`countryday-totals-cutover`); a reader counts DISTINCT (country, date).
 */

const PREFIX = "travtrack-countryday-dayrule-";
const CUTOVER = "2026-11-30T20:00:00Z";
const PR = "America/Puerto_Rico";
const at = (iso: string) => Date.parse(iso);
const countryAt = () => "PR";

describe("CountryDay.dayRule — the seam and the travel-local cut", () => {
  const switches = travTrackSwitches();
  let userId: string;

  const project = async (days: string[]) => {
    await prisma.$transaction((tx) => markTravTrackDaysDirty(tx, userId, days));
    return projectTravTrackCountryDays(userId, { countryAt });
  };
  const rows = () =>
    prisma.countryDay.findMany({
      where: { userId, source: "travtrack" },
      orderBy: [{ date: "asc" }, { dayRule: "asc" }],
      select: { date: true, dayRule: true, countryCode: true, pointCount: true },
    });
  const shown = async () =>
    (await rows()).map((r) => [r.date.toISOString().slice(0, 10), r.dayRule, r.pointCount]);
  const fix = (iso: string) => storePoint(userId, { t: at(iso), lat: 18.4, lon: -66.1, zone: PR });

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
  });

  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await setLocationProvider(userId, "travtrack");
    await wipeTravTrack([userId]);
    await prisma.countryDay.deleteMany({ where: { userId } });
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    await prisma.dayRuleSpan.deleteMany({ where: { userId } });
    await prisma.dayRuleSpan.create({
      data: { userId, kind: "cutover", fromAt: new Date(CUTOVER) },
    });
    await prisma.travTrackDerivationState.upsert({
      where: { userId },
      create: { userId, countryReducerVersion: COUNTRY_DAY_REDUCER_VERSION },
      update: { countryReducerVersion: COUNTRY_DAY_REDUCER_VERSION, lastErrorKind: null },
    });
  });

  afterAll(async () => {
    await switches.restore();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("countryday-totals-cutover: every instant is in exactly one row across the seam", async () => {
    // Before the cutover: UTC day 2026-11-30 (4 fixes). After it, still 11-30 in Puerto Rico
    // (UTC-4) until 04:00Z: 3 fixes on the seam date, 2 fixes on local 12-01.
    for (const t of ["12:00", "14:00", "16:00", "18:00"]) await fix(`2026-11-30T${t}:00Z`);
    for (const t of ["21:00", "22:30", "23:50"]) await fix(`2026-11-30T${t}:00Z`);
    await fix("2026-12-01T00:30:00Z");
    await fix("2026-12-01T05:00:00Z");
    await fix("2026-12-01T09:00:00Z");

    const result = await project(["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]);

    expect(result).toMatchObject({ status: "done", errorKind: null });
    expect(await shown()).toEqual([
      ["2026-11-30", "local", 4], // 21:00, 22:30, 23:50 and 00:30Z are all 11-30 in San Juan
      ["2026-11-30", "utc", 4],
      ["2026-12-01", "local", 2],
    ]);
    const total = (await rows()).reduce((n, r) => n + r.pointCount, 0);
    expect(total).toBe(10);
  });

  it("a reader counts the seam date's country once, with the points summed", async () => {
    for (const t of ["12:00", "21:00"]) await fix(`2026-11-30T${t}:00Z`);
    await project(["2026-11-29", "2026-11-30", "2026-12-01"]);
    const stored = await prisma.countryDay.findMany({ where: { userId, source: "travtrack" } });
    expect(stored).toHaveLength(2);

    const distinct = collapseCountryDays(stored);

    expect(distinct).toHaveLength(1);
    expect(distinct[0]).toMatchObject({ countryCode: "PR", pointCount: 2 });
  });

  it("after the cutover a night in Puerto Rico belongs to the day it is there, not the UTC day", async () => {
    // 01:30Z on 12-02 is 21:30 on 12-01 in San Juan: its day is 12-01, not 12-02.
    await fix("2026-12-02T01:30:00Z");
    await project(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(await shown()).toEqual([["2026-12-01", "local", 1]]);
  });

  it("a row of a cut that no window forms any more is removed when its days are re-derived", async () => {
    await fix("2026-11-30T12:00:00Z");
    await project(["2026-11-29", "2026-11-30", "2026-12-01"]);
    expect(await shown()).toEqual([["2026-11-30", "utc", 1]]);
    // The cutover moves behind the fix: its day is now a travel-local one.
    await prisma.dayRuleSpan.deleteMany({ where: { userId } });
    await prisma.dayRuleSpan.create({
      data: { userId, kind: "cutover", fromAt: new Date("2026-11-30T00:00:00Z") },
    });
    await project(["2026-11-29", "2026-11-30", "2026-12-01"]);
    expect(await shown()).toEqual([["2026-11-30", "local", 1]]);
  });
});
