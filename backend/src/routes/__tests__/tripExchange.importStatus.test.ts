import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { readTripArchive, type TripArchive } from "../../services/trip/exchange/readArchive";
import { commitTripFile } from "../../services/trip/exchange/commit";
import { seedFullTrip, type SeededTrip } from "./tripExchange.fixture";

// The final recompute is what usually corrects a trip's status; without it the row must already be
// right, or a failing recompute leaves the file's word (`status ?? "planned"`) on the trip.
jest.mock("../../services/tripStatusService", () => ({
  ...(jest.requireActual("../../services/tripStatusService") as object),
  recomputeTripStatus: async () => undefined,
}));

const stamp = Date.now();

describe("trip import — the new trip's status comes from its own dates (rule 5)", () => {
  let owner: string;
  let importer: string;
  let seeded: SeededTrip;
  let exported: TripArchive;

  beforeAll(async () => {
    owner = (
      await prisma.user.create({ data: { username: `tx-st-a-${stamp}`, passwordHash: "x" } })
    ).id;
    importer = (
      await prisma.user.create({ data: { username: `tx-st-b-${stamp}`, passwordHash: "x" } })
    ).id;
    seeded = await seedFullTrip(owner, stamp);
    const res = await request(app)
      .get(`/api/v1/trips/${seeded.tripId}/export`)
      .set("Cookie", `auth_token=${generateToken(owner)}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on("data", (c: Buffer) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    exported = readTripArchive(res.body as Buffer);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [owner, importer] } } });
    await prisma.port.deleteMany({ where: { id: seeded.portId } });
    await prisma.$disconnect();
  });

  it("does not stamp 'planned' on an imported trip whose days are long past", async () => {
    const archive: TripArchive = {
      ...exported,
      file: { ...exported.file, trip: { ...exported.file.trip, status: "planned" } },
    };
    await commitTripFile(importer, archive);
    const trip = await prisma.trip.findFirstOrThrow({ where: { userId: importer } });
    expect(trip.status).toBe("completed");
  }, 30_000);
});
