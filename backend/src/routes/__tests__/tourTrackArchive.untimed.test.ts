import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { detectSourceApp } from "../../services/tour/tracks/untimedTrack";
import { trackToGpx } from "../../services/tour/tracks/gpxArchive";

/**
 * Rides saved without timestamps (Kurviger, Calimoto, MyRoute-app exports, a
 * `<rte>`, tours a relative saved years ago): the file knows where, the user
 * says when. Synthetic fixtures only.
 */

/** A ride of `n` points heading north-east from `start`, about 1.4 km per 10 points. */
function ride(start: [number, number], n = 60, step = 0.0012): Array<[number, number]> {
  return Array.from({ length: n }, (_, i) => [start[0] + i * step, start[1] + i * step * 0.8]);
}

function gpx(
  points: Array<[number, number]>,
  opts: { creator?: string; metaTime?: string; times?: boolean; route?: boolean } = {}
): Buffer {
  const el = opts.route ? "rtept" : "trkpt";
  const body = points
    .map(
      ([lat, lon], i) =>
        `<${el} lat="${lat}" lon="${lon}">${
          opts.times ? `<time>2026-05-01T08:${String(i % 60).padStart(2, "0")}:00Z</time>` : ""
        }</${el}>`
    )
    .join("");
  const wrapped = opts.route ? `<rte>${body}</rte>` : `<trk><trkseg>${body}</trkseg></trk>`;
  return Buffer.from(
    `<?xml version="1.0"?><gpx version="1.1" creator="${opts.creator ?? "x"}" xmlns="http://www.topografix.com/GPX/1/1">` +
      (opts.metaTime ? `<metadata><time>${opts.metaTime}</time></metadata>` : "") +
      `${wrapped}</gpx>`
  );
}

describe("track import without timestamps", () => {
  const USER = "untimedgpxuser";
  let userId: string;
  let cookie: string;

  function importFiles(
    files: Array<[string, Buffer]>,
    dryRun: boolean,
    extra: { vehicle?: string; choices?: Record<string, unknown> } = {}
  ) {
    let req = request(app)
      .post("/api/v1/track-archive/import")
      .set("Cookie", cookie)
      .field("dryRun", String(dryRun));
    if (extra.vehicle) req = req.field("vehicle", extra.vehicle);
    if (extra.choices) req = req.field("choices", JSON.stringify(extra.choices));
    for (const [name, content] of files) req = req.attach("files", content, name);
    return req;
  }

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: USER } });
    const u = await prisma.user.create({ data: { username: USER, passwordHash: "x" } });
    userId = u.id;
    cookie = `auth_token=${generateToken(u.id)}`;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: USER } });
    await prisma.$disconnect();
  });

  it("imports an untimed GPX on the date the user gave, with the vehicle and source app", async () => {
    const file = gpx(ride([47.4, 11.1]), { creator: "Kurviger 4.1", route: true });
    const res = await importFiles([["pass.gpx", file]], false, {
      choices: { "pass.gpx": { date: "2026-05-17", startTime: "09:30", vehicle: "motorcycle" } },
    });
    expect(res.status).toBe(200);
    expect(res.body.files[0]).toMatchObject({
      action: "createTour",
      sourceApp: "Kurviger",
      suggestedVehicle: "motorcycle",
      untimed: { date: "2026-05-17", dateSource: "user" },
    });

    const tour = await prisma.tripRoute.findFirstOrThrow({
      where: { id: res.body.files[0].tourId },
      include: { tracks: true },
    });
    expect(tour.vehicle).toBe("motorcycle");
    expect(tour.tags).toEqual(["Kurviger"]);
    expect(tour.tourDate?.toISOString().slice(0, 10)).toBe("2026-05-17");
    expect(tour.tourStartMinute).toBe(9 * 60 + 30);
    const track = tour.tracks[0];
    expect(track.timesKnown).toBe(false);
    // The start is the typed day, never a duration: both ends are the same instant.
    expect(track.endedAt.getTime()).toBe(track.startedAt.getTime());
    expect(track.movingSeconds).toBeNull();
    expect(track.distanceKm).toBeGreaterThan(5);
  });

  it("asks for the date when the file names none, and defaults to the file's metadata day", async () => {
    const bare = gpx(ride([48.1, 11.5]), { creator: "calimoto" });
    const asked = await importFiles([["bare.gpx", bare]], true);
    expect(asked.body.files[0]).toMatchObject({
      action: "error",
      message: "dateRequired",
      sourceApp: "Calimoto",
      suggestedVehicle: "motorcycle",
    });
    expect(asked.body.files[0].untimed.date).toBeNull();

    const meta = gpx(ride([48.1, 11.5]), { metaTime: "2025-08-03T10:00:00Z" });
    const defaulted = await importFiles([["meta.gpx", meta]], true);
    expect(defaulted.body.files[0]).toMatchObject({
      action: "createTour",
      untimed: { date: "2025-08-03", dateSource: "file" },
    });
    // A dry run writes nothing.
    expect(await prisma.tripRoute.count({ where: { userId, name: "meta" } })).toBe(0);
  });

  it("leaves a GPX with times exactly as before: timed, from its own clock", async () => {
    const file = gpx(ride([50.1, 8.6]), { times: true });
    const res = await importFiles([["timed.gpx", file]], false, {
      choices: { "timed.gpx": { date: "2030-01-01" } },
    });
    expect(res.body.files[0]).toMatchObject({ action: "createTour" });
    expect(res.body.files[0].untimed).toBeUndefined();
    const track = await prisma.tripRouteTrack.findFirstOrThrow({
      where: { routeId: res.body.files[0].tourId },
    });
    expect(track.timesKnown).toBe(true);
    expect(track.startedAt.toISOString()).toBe("2026-05-01T08:00:00.000Z");
    expect(track.endedAt.getTime()).toBeGreaterThan(track.startedAt.getTime());
  });

  it("recognises the same untimed ride twice — by geometry and by near-identical start, end and length", async () => {
    const points = ride([45.0, 7.0], 80);
    const first = await importFiles([["a.gpx", gpx(points, { creator: "Kurviger" })]], false, {
      choices: { "a.gpx": { date: "2026-06-01" } },
    });
    expect(first.body.files[0].action).toBe("createTour");

    // Same geometry, another app's export.
    const again = await importFiles([["b.gpx", gpx(points, { creator: "REVER" })]], false, {
      choices: { "b.gpx": { date: "2026-06-02" } },
    });
    expect(again.body.files[0]).toMatchObject({
      action: "duplicate",
      tourId: first.body.files[0].tourId,
    });

    // The same road re-saved with a different point density and a few metres off.
    const resampled = ride([45.00002, 7.00002], 41, 0.00237);
    const near = await importFiles([["c.gpx", gpx(resampled)]], false, {
      choices: { "c.gpx": { date: "2026-06-03" } },
    });
    expect(near.body.files[0].action).toBe("duplicate");

    // Another road is another ride.
    const other = await importFiles([["d.gpx", gpx(ride([45.5, 7.5], 80))]], false, {
      choices: { "d.gpx": { date: "2026-06-04" } },
    });
    expect(other.body.files[0].action).toBe("createTour");
  });

  it("does not mistake two out-and-back loops from the same start for one ride", async () => {
    const leg = (dLat: number, dLon: number): Array<[number, number]> =>
      Array.from({ length: 30 }, (_, i) => [46 + i * dLat, 8 + i * dLon]);
    const loopOf = (dLat: number, dLon: number) => [
      ...leg(dLat, dLon),
      ...leg(dLat, dLon).reverse(),
    ];
    const east = await importFiles([["east.gpx", gpx(loopOf(0, 0.0015))]], false, {
      choices: { "east.gpx": { date: "2026-07-01" } },
    });
    const north = await importFiles([["north.gpx", gpx(loopOf(0.001, 0))]], false, {
      choices: { "north.gpx": { date: "2026-07-02" } },
    });
    expect(east.body.files[0].action).toBe("createTour");
    expect(north.body.files[0].action).toBe("createTour");
  });

  it("rejects a malformed date in the choices instead of storing it", async () => {
    const res = await importFiles([["x.gpx", gpx(ride([44, 6]))]], true, {
      choices: { "x.gpx": { date: "17.05.2026" } },
    });
    expect(res.status).toBe(400);
  });

  it("keeps null times through the GPX export: no invented time, and re-import stays untimed", async () => {
    const track = await prisma.tripRouteTrack.findFirstOrThrow({
      where: { route: { userId }, timesKnown: false },
      include: { route: true },
    });
    const xml = trackToGpx(track.route, track);
    expect(xml).not.toContain("<time>");
    expect(xml).toContain('"timesKnown":false');

    const res = await request(app)
      .get(`/api/v1/tours/${track.routeId}/tracks/${track.id}/gpx`)
      .set("Cookie", cookie)
      .buffer(true)
      .parse((r, cb) => {
        let data = "";
        r.on("data", (c: Buffer) => (data += c.toString()));
        r.on("end", () => cb(null, data));
      });
    expect(res.status).toBe(200);
    expect(res.body).not.toContain("<time>");

    // Stats read distance and climb only; the list endpoint tells the client the day is typed.
    const list = await request(app)
      .get(`/api/v1/tours/${track.routeId}/tracks`)
      .set("Cookie", cookie);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).toContain('"timesKnown":false');
  });
});

describe("source app detection", () => {
  it.each([
    ["Kurviger 4.2.1", "Kurviger", true],
    ["calimoto - the motorcycle app", "Calimoto", true],
    ["REVER", "REVER", true],
    ["MyRoute-app", "MyRoute-app", true],
    ["Garmin zūmo XT2", "Garmin zūmo", true],
    ["Garmin BaseCamp", "Garmin", false],
  ])("preselects Motorrad from creator %s", (creator, name, motorcycle) => {
    expect(detectSourceApp(creator)).toEqual({ name, motorcycle });
  });

  it("leaves an unknown or missing creator alone", () => {
    expect(detectSourceApp("Strava")).toBeNull();
    expect(detectSourceApp(null)).toBeNull();
  });
});
