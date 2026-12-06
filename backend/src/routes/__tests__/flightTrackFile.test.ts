import request from "supertest";

import "../../services/openapi/paths";
import { buildOpenApiDocument } from "../../services/openapi/registry";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { FILE_LIMITS } from "../../config/constants";
import { standThenMove, toGpx } from "../../services/tracks/__tests__/jitterFixtures";
import { readFileSync } from "fs";
import { join } from "path";
import { strToU8, zipSync } from "fflate";

const fixture = (name: string): Buffer =>
  readFileSync(join(__dirname, "../../services/flightDevice/__tests__/fixtures", name));

/**
 * A recorded flight track uploaded as a FILE (forgejo#312): GPX or KML from a
 * logger or a flight tracker's export, stored in the same one-per-flight
 * `FlightTrack` row the Companion writes, and refused with a stable reason
 * when it cannot be used.
 *
 * The line runs due east along 50°N from 08:00Z, one point a minute, 0.2°
 * (~14 km) per step.
 */

const DEPARTURE = Date.parse("2026-10-03T08:00:00Z");

function positions(count: number, from = DEPARTURE) {
  return Array.from({ length: count }, (_, i) => ({
    t: new Date(from + i * 60_000).toISOString(),
    lat: 50,
    lon: Number((8 + i * 0.2).toFixed(4)),
    alt: 10_000 + i,
  }));
}

function gpx(count: number, from = DEPARTURE): Buffer {
  const pts = positions(count, from)
    .map(
      (p) => `<trkpt lat="${p.lat}" lon="${p.lon}"><ele>${p.alt}</ele><time>${p.t}</time></trkpt>`
    )
    .join("");
  return Buffer.from(
    `<?xml version="1.0"?><gpx version="1.1" creator="test"><trk><name>LH718</name><trkseg>${pts}</trkseg></trk></gpx>`
  );
}

function kmlTrack(count: number): Buffer {
  const ps = positions(count);
  return Buffer.from(
    `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">` +
      `<Document><Placemark><name>DLH718</name><gx:Track>` +
      ps.map((p) => `<when>${p.t}</when>`).join("") +
      ps.map((p) => `<gx:coord>${p.lon} ${p.lat} ${p.alt}</gx:coord>`).join("") +
      `</gx:Track></Placemark></Document></kml>`
  );
}

function kmlLine(count: number): Buffer {
  const coords = positions(count)
    .map((p) => `${p.lon},${p.lat}`)
    .join(" ");
  return Buffer.from(
    `<kml><Placemark><LineString><coordinates>${coords}</coordinates></LineString></Placemark></kml>`
  );
}

describe("Flight track file upload — POST /flights/:id/track/file", () => {
  let cookie: string;
  let userId: string;
  let otherUserId: string;
  let flightId: string;
  let otherFlightId: string;
  let unscheduledFlightId: string;

  const upload = (id: string, file: Buffer, name: string, replace?: boolean) => {
    const req = request(app).post(`/api/v1/flights/${id}/track/file`).set("Cookie", cookie);
    if (replace !== undefined) req.field("replace", String(replace));
    return req.attach("file", file, name);
  };

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: { in: ["fltfile", "fltfileother"] } } });
    const u = await prisma.user.create({
      data: { username: "fltfile", passwordHash: await hashPassword("password123") },
    });
    const o = await prisma.user.create({
      data: { username: "fltfileother", passwordHash: await hashPassword("password123") },
    });
    userId = u.id;
    otherUserId = o.id;
    cookie = `auth_token=${generateToken(u.id)}`;
  });

  beforeEach(async () => {
    await prisma.flight.deleteMany({ where: { userId: { in: [userId, otherUserId] } } });
    const base = {
      depIata: "MUC",
      arrIata: "ICN",
      depLat: 48.354,
      depLon: 11.786,
      arrLat: 37.469,
      arrLon: 126.451,
      flightNumber: "LH718",
      departureTime: new Date(DEPARTURE),
      arrivalTime: new Date(DEPARTURE + 11 * 3_600_000),
      status: "flown",
    };
    flightId = (await prisma.flight.create({ data: { ...base, userId } })).id;
    otherFlightId = (await prisma.flight.create({ data: { ...base, userId: otherUserId } })).id;
    unscheduledFlightId = (
      await prisma.flight.create({
        data: { ...base, userId, departureTime: null, arrivalTime: null, status: "historical" },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
    await prisma.$disconnect();
  });

  it("stores a GPX recording as the flight's track and serves its line", async () => {
    const res = await upload(flightId, gpx(60), "LH718.gpx");
    expect(res.status).toBe(201);
    expect(res.body.replayed).toBe(false);
    expect(res.body.track).toMatchObject({ flightId, source: "gpx", pointCount: 60 });

    const get = await request(app).get(`/api/v1/flights/${flightId}/track`).set("Cookie", cookie);
    expect(get.body.track.geometry[0]).toEqual([8, 50]);
    expect(get.body.track.times.startedAt.utc).toBe("2026-10-03T08:00:00.000Z");
    expect(get.body.track.elevations).not.toBeNull();
    expect(get.body.track.distanceKm).toBeGreaterThan(820);
    expect(get.body.track.distanceKm).toBeLessThan(870);
  });

  it("stores a KML gx:Track with its altitudes", async () => {
    const res = await upload(flightId, kmlTrack(30), "export.kml");
    expect(res.status).toBe(201);
    expect(res.body.track).toMatchObject({ source: "kml", pointCount: 30 });
    const stored = await prisma.flightTrack.findUniqueOrThrow({ where: { flightId } });
    expect(stored.elevations).not.toBeNull();
  });

  it("stores a KML file whatever it is named — the bytes decide", async () => {
    const res = await upload(flightId, kmlTrack(10), "download.xml");
    expect(res.status).toBe(201);
    expect(res.body.track.source).toBe("kml");
  });

  it("places an untimed line in the flight's own schedule", async () => {
    const res = await upload(flightId, kmlLine(20), "route.kml");
    expect(res.status).toBe(201);
    const stored = await prisma.flightTrack.findUniqueOrThrow({ where: { flightId } });
    expect(stored.startedAt.toISOString()).toBe("2026-10-03T08:00:00.000Z");
    expect(stored.endedAt.toISOString()).toBe("2026-10-03T19:00:00.000Z");
    // No altitude in the file — none invented.
    expect(stored.elevations).toBeNull();
    // No times either: standing and moving cannot be told apart, so the
    // jitter filter reports "not checked", never a found-nothing 0.
    expect(stored.jitterDropped).toBeNull();
  });

  it("filters a GPX's gate jitter like the phone's own recording (forgejo#319)", async () => {
    const rec = standThenMove({
      at: { lat: 48.354, lon: 11.786 },
      startMs: DEPARTURE - 20 * 60_000,
      standMinutes: 20,
      wanderM: 150,
      kmh: 250,
      moveSeconds: 900,
      stepS: 10,
    });
    const res = await upload(flightId, toGpx(rec.fixes), "gate.gpx");
    expect(res.status).toBe(201);
    expect(res.body.track.jitterDropped).toBeGreaterThanOrEqual(Math.floor(rec.standing * 0.9));
    const stored = await prisma.flightTrack.findUniqueOrThrow({ where: { flightId } });
    // Within 3 %: a file carries no accuracy, so the cloud's outermost
    // scatter (±150 m against a 100 m floor) may stand at the stay's edges.
    expect(Math.abs(stored.distanceKm - rec.trueKm) / rec.trueKm).toBeLessThan(0.03);
  });

  it("refuses an untimed line on a flight with no schedule to place it in", async () => {
    const res = await upload(unscheduledFlightId, kmlLine(20), "route.kml");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("TRACK_NO_TIMESTAMPS");
    expect(await prisma.flightTrack.count({ where: { flightId: unscheduledFlightId } })).toBe(0);
  });

  it.each([
    [
      "a day-only flight (noon placeholders)",
      {
        departureTime: new Date("2026-10-03T12:00:00Z"),
        arrivalTime: new Date("2026-10-03T12:00:00Z"),
        depTimeSemantics: "DATE_ONLY",
        arrTimeSemantics: "DATE_ONLY",
      },
    ],
    [
      "a year-only flight (period placeholders)",
      {
        departureTime: new Date("2026-01-01T00:00:00Z"),
        arrivalTime: new Date("2026-01-01T00:00:00Z"),
        depTimeSemantics: "UNKNOWN",
        arrTimeSemantics: "UNKNOWN",
        depPrecision: "year",
      },
    ],
  ])("refuses an untimed line on %s rather than invent its times", async (_label, clock) => {
    const flight = await prisma.flight.create({
      data: {
        userId,
        depIata: "MUC",
        arrIata: "ICN",
        depLat: 48.354,
        depLon: 11.786,
        arrLat: 37.469,
        arrLon: 126.451,
        flightNumber: "LH718",
        status: "historical",
        ...clock,
      },
    });
    const res = await upload(flight.id, kmlLine(20), "route.kml");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("TRACK_NO_TIMESTAMPS");
    expect(await prisma.flightTrack.count({ where: { flightId: flight.id } })).toBe(0);
  });

  it.each([
    [
      "broken GPX",
      Buffer.from("<gpx><trk><trkseg><trkpt lat="),
      "broken.gpx",
      "TRACK_FILE_UNREADABLE",
    ],
    ["a KML with a single position", kmlLine(1), "one.kml", "TRACK_KML_NO_TRACK"],
    [
      "a FlightAware KML of only the two airports",
      fixture("flightaware-airports-only.kml"),
      "DLH100.kml",
      "TRACK_KML_NO_TRACK",
    ],
    ["a KML that is not XML", Buffer.from("<kml><Placemark>"), "a.kml", "TRACK_KML_INVALID"],
    [
      "a ZIP without a KML",
      Buffer.from(zipSync({ "a.txt": strToU8("x") })),
      "a.kmz",
      "TRACK_KMZ_NO_KML",
    ],
    [
      "a CSV that is not Flightradar24's",
      Buffer.from("Date,Flight\n"),
      "log.csv",
      "TRACK_CSV_COLUMNS",
    ],
    [
      "a file that is no track at all",
      Buffer.from("%PDF-1.7 not a track"),
      "ticket.pdf",
      "TRACK_FILE_UNSUPPORTED",
    ],
  ])("refuses %s with its own code", async (_label, file, name, code) => {
    const res = await upload(flightId, file, name);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
    expect(await prisma.flightTrack.count({ where: { flightId } })).toBe(0);
  });

  it("stores a Flightradar24 CSV as `csv`, its feet as metres", async () => {
    const res = await upload(flightId, fixture("flightradar24-track.csv"), "DLH100.csv");
    expect(res.status).toBe(201);
    expect(res.body.track).toMatchObject({ source: "csv" });
    const stored = await prisma.flightTrack.findUniqueOrThrow({ where: { flightId } });
    // The column is the profile, `[km, metres]` pairs.
    const metres = (stored.elevations as Array<[number, number]>).map(([, m]) => m);
    expect(Math.max(...metres)).toBeCloseTo(30_000 * 0.3048, 0);
  });

  it("stores a KMZ of a FlightAware export as `kml`", async () => {
    const kmz = Buffer.from(
      zipSync({ "doc.kml": new Uint8Array(fixture("flightaware-track.kml")) })
    );
    const res = await upload(flightId, kmz, "DLH100.kmz");
    expect(res.status).toBe(201);
    expect(res.body.track).toMatchObject({ source: "kml" });
    expect(res.body.track.times.startedAt.utc).toBe("2026-10-03T08:00:00.000Z");
  });

  it("stores a Flightradar24 KML from its timed positions", async () => {
    const res = await upload(flightId, fixture("flightradar24-playback.kml"), "LH100.kml");
    expect(res.status).toBe(201);
    expect(res.body.track.times.endedAt.utc).toBe("2026-10-03T08:48:00.000Z");
  });

  it("refuses a request without a file", async () => {
    const res = await request(app)
      .post(`/api/v1/flights/${flightId}/track/file`)
      .set("Cookie", cookie)
      .field("replace", "false");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("TRACK_FILE_MISSING");
  });

  it("refuses a file over the size limit", async () => {
    const big = Buffer.alloc(FILE_LIMITS.GPX_TRACK_MAX_SIZE + 1, " ");
    const res = await upload(flightId, big, "huge.gpx");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("TRACK_FILE_TOO_LARGE");
  });

  it("refuses a recording a day away from the flight", async () => {
    const res = await upload(flightId, gpx(10, DEPARTURE + 36 * 3_600_000), "late.gpx");
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("TRACK_OUTSIDE_FLIGHT");
  });

  it("refuses an invalid replace field", async () => {
    const res = await upload(flightId, gpx(10), "a.gpx").field("replace", "maybe");
    expect(res.status).toBe(400);
  });

  it("answers the same file twice as a replay and writes nothing", async () => {
    const first = await upload(flightId, gpx(30), "a.gpx");
    const again = await upload(flightId, gpx(30), "renamed.gpx");
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(again.body.track.id).toBe(first.body.track.id);
  });

  it("never displaces a stored recording unless asked to replace it", async () => {
    await upload(flightId, gpx(60), "full.gpx");
    const refused = await upload(flightId, kmlTrack(5), "partial.kml");
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("TRACK_ALREADY_RECORDED");
    expect((await prisma.flightTrack.findUniqueOrThrow({ where: { flightId } })).pointCount).toBe(
      60
    );

    const replaced = await upload(flightId, kmlTrack(5), "partial.kml", true);
    expect(replaced.status).toBe(201);
    const now = await prisma.flightTrack.findUniqueOrThrow({ where: { flightId } });
    expect(now).toMatchObject({ source: "kml", pointCount: 5 });
  });

  it("answers another user's flight like a missing one", async () => {
    const res = await upload(otherFlightId, gpx(10), "a.gpx");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("FLIGHT_NOT_FOUND");
    expect(await prisma.flightTrack.count({ where: { flightId: otherFlightId } })).toBe(0);
  });
});

describe("Recorded flight lines for the map — GET /flights/track-lines", () => {
  let cookie: string;
  let userId: string;
  let otherUserId: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: { in: ["fltlines", "fltlinesother"] } } });
    userId = (
      await prisma.user.create({
        data: { username: "fltlines", passwordHash: await hashPassword("password123") },
      })
    ).id;
    otherUserId = (
      await prisma.user.create({
        data: { username: "fltlinesother", passwordHash: await hashPassword("password123") },
      })
    ).id;
    cookie = `auth_token=${generateToken(userId)}`;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
    await prisma.$disconnect();
  });

  it("serves the caller's recorded lines only, keyed by flight", async () => {
    const base = { depIata: "MUC", arrIata: "FRA", depLat: 48, depLon: 11, arrLat: 50, arrLon: 8 };
    const mine = await prisma.flight.create({ data: { ...base, userId } });
    const bare = await prisma.flight.create({ data: { ...base, userId } });
    const theirs = await prisma.flight.create({ data: { ...base, userId: otherUserId } });
    const row = {
      source: "gpx",
      uploadId: "u",
      startedAt: new Date(DEPARTURE),
      endedAt: new Date(DEPARTURE + 3_600_000),
      geometry: [
        [11, 48],
        [9, 49],
        [8.5, 49.5],
        [8, 50],
      ],
      segmentStarts: [0, 2],
      cumulativeKm: [0, 160, 160, 230],
      pointCount: 4,
      distanceKm: 230,
    };
    await prisma.flightTrack.create({ data: { ...row, flightId: mine.id } });
    await prisma.flightTrack.create({ data: { ...row, flightId: theirs.id } });

    const res = await request(app).get("/api/v1/flights/track-lines").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      lines: [
        { flightId: mine.id, geometry: row.geometry, segmentStarts: [0, 2], origin: "travstats" },
      ],
    });
    expect(JSON.stringify(res.body)).not.toContain(bare.id);
  });

  it("geometry vertices are [longitude, latitude] (GeoJSON), the order the OpenAPI schema states", async () => {
    // Munich is lat 48 / lon 11: read as [lat, lon] the first vertex would be [48, 11].
    const flight = await prisma.flight.create({
      data: {
        depIata: "MUC",
        arrIata: "FRA",
        depLat: 48,
        depLon: 11,
        arrLat: 50,
        arrLon: 8,
        userId,
      },
    });
    await prisma.flightTrack.create({
      data: {
        flightId: flight.id,
        source: "gpx",
        uploadId: "u",
        startedAt: new Date(DEPARTURE),
        endedAt: new Date(DEPARTURE + 3_600_000),
        geometry: [
          [11, 48],
          [8, 50],
        ],
        segmentStarts: [0],
        cumulativeKm: [0, 300],
        pointCount: 2,
        distanceKm: 300,
      },
    });
    const res = await request(app).get("/api/v1/flights/track-lines").set("Cookie", cookie);
    const line = res.body.lines.find((l: { flightId: string }) => l.flightId === flight.id);
    expect(line.geometry[0]).toEqual([flight.depLon, flight.depLat]);
    expect(line.geometry[1]).toEqual([flight.arrLon, flight.arrLat]);
    const doc = buildOpenApiDocument() as unknown as {
      paths: Record<string, { get: { responses: Record<string, any> } }>; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    const schema =
      doc.paths["/flights/track-lines"].get.responses["200"].content["application/json"].schema;
    expect(JSON.stringify(schema)).toContain("[longitude, latitude]");
  });

  it("needs a login", async () => {
    const res = await request(app).get("/api/v1/flights/track-lines");
    expect(res.status).toBe(401);
  });
});
