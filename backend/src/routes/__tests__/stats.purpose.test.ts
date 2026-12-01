import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";

describe("statistics purpose query (DB)", () => {
  let userId: string;
  let cookie: string;
  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { username: "stats-purpose-split", passwordHash: "unused" },
    });
    userId = user.id;
    cookie = `auth_token=${generateToken(userId)}`;
    const trip = await prisma.trip.create({ data: { userId, name: "Work", category: "business" } });
    const mixedTrip = await prisma.trip.create({
      data: { userId, name: "Mixed", category: "mixed" },
    });
    for (const purpose of ["business", "private", "unknown", null]) {
      // A flight stores only business/private/null; "unknown" is a null purpose on a mixed trip.
      await prisma.flight.create({
        data: {
          userId,
          tripId: purpose === "unknown" ? mixedTrip.id : trip.id,
          purpose: purpose === "unknown" ? null : purpose,
          status: "flown",
          depLat: 50.03,
          depLon: 8.57,
          arrLat: 51.47,
          arrLon: -0.45,
          depIata: "FRA",
          arrIata: "LHR",
          departureTime: new Date("2025-01-01T10:00:00Z"),
          arrivalTime: new Date("2025-01-01T11:00:00Z"),
        },
      });
    }
  });
  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
  });
  it.each([
    ["", 4],
    ["business", 2],
    ["private", 1],
  ])("summary purpose=%s counts %s", async (purpose, count) => {
    const response = await request(app)
      .get(`/api/v1/stats/summary${purpose ? `?purpose=${purpose}` : ""}`)
      .set("Cookie", cookie);
    expect(response.status).toBe(200);
    expect(response.body.totalFlights).toBe(count);
  });
  it("composed sections and individual routes use the same filtered population", async () => {
    const page = await request(app)
      .get("/api/v1/stats/page?include=airlines&purpose=business")
      .set("Cookie", cookie);
    const single = await request(app)
      .get("/api/v1/stats/airlines?purpose=business")
      .set("Cookie", cookie);
    expect(page.status).toBe(200);
    expect(single.status).toBe(200);
    expect(page.body.airlines).toEqual(single.body);
    expect(page.body.airlines.total + page.body.airlines.flightsWithoutAirline).toBe(2);
  });
  it("rejects unsupported groups", async () => {
    expect(
      (await request(app).get("/api/v1/stats/page?purpose=mixed").set("Cookie", cookie)).status
    ).toBe(400);
  });
});
