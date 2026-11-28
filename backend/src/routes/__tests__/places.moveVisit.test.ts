import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";

/**
 * A visit moves to another place without losing anything (rc.52): a visit on a wrongly merged
 * catalogue place ("Dubai Fountain" vs "Dubai Fountain / Burj Lake") could only be deleted and
 * re-created, which lost its photos and documents.
 */
describe("PATCH /places/visits/:id with placeId", () => {
  let userId: string;
  let otherId: string;
  let cookie: string;

  const mkUser = async (name: string) =>
    (
      await prisma.user.create({
        data: { username: `${name}_${Date.now()}`, passwordHash: await hashPassword("pw-test-1") },
      })
    ).id;
  const mkPlace = (owner: string, name: string) =>
    prisma.place.create({
      data: { userId: owner, name, category: "landmark", lat: 25.1955, lon: 55.2742 },
    });

  beforeAll(async () => {
    userId = await mkUser("move_visit");
    otherId = await mkUser("move_visit_other");
    cookie = `auth_token=${generateToken(userId)}`;
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
    await prisma.$disconnect();
  });

  it("keeps the visit id, its photos and its documents on the new place", async () => {
    const wrong = await mkPlace(userId, "Dubai Fountain");
    const right = await mkPlace(userId, "Dubai Fountain / Burj Lake");
    const visit = await prisma.placeVisit.create({
      data: { userId, placeId: wrong.id, notes: "Abends", rating: 5 },
    });
    await prisma.placeVisitPhoto.create({
      data: { placeVisitId: visit.id, mimetype: "image/jpeg", sizeBytes: 10 },
    });
    await prisma.document.create({
      data: {
        userId,
        placeVisitId: visit.id,
        storedName: "x.pdf",
        mimetype: "application/pdf",
        sizeBytes: 1,
        sha256: "0".repeat(64),
        format: "pdf",
      },
    });

    const res = await request(app)
      .patch(`/api/v1/places/visits/${visit.id}`)
      .set("Cookie", cookie)
      .send({ placeId: right.id })
      .expect(200);

    expect(res.body.data).toMatchObject({ id: visit.id, placeId: right.id, notes: "Abends" });
    expect(await prisma.placeVisitPhoto.count({ where: { placeVisitId: visit.id } })).toBe(1);
    expect(await prisma.document.count({ where: { placeVisitId: visit.id } })).toBe(1);
    expect(await prisma.placeVisit.count({ where: { placeId: wrong.id } })).toBe(0);
  });

  it("refuses another account's place and leaves the visit where it was", async () => {
    const mine = await mkPlace(userId, "Burj Khalifa");
    const theirs = await mkPlace(otherId, "Burj Khalifa");
    const visit = await prisma.placeVisit.create({ data: { userId, placeId: mine.id } });
    await request(app)
      .patch(`/api/v1/places/visits/${visit.id}`)
      .set("Cookie", cookie)
      .send({ placeId: theirs.id })
      .expect(404);
    expect((await prisma.placeVisit.findUniqueOrThrow({ where: { id: visit.id } })).placeId).toBe(
      mine.id
    );
  });
});
