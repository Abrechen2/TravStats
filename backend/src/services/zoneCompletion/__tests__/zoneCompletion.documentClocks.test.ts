import fs from "fs";

import { prisma } from "../../../db";
import { documentPath, ensureDocumentDir } from "../../documents/documentStore";
import { legacyDocumentClocks } from "../domains/legacyDocumentClocks";
import { createUser } from "./fixture";

/** The filed document of a flight is read from disk; an unreadable one adds nothing. */
describe("legacy document clocks", () => {
  let userId: string;
  const stored: string[] = [];

  beforeAll(async () => {
    userId = await createUser(`zc-docclock-${Date.now()}`);
    ensureDocumentDir();
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    for (const name of stored) fs.rmSync(documentPath(name), { force: true });
  });

  it("collects the clocks next to the flight number and ignores an unreadable file", async () => {
    const flight = await prisma.flight.create({
      data: {
        userId,
        flightNumber: "XX2192",
        departureTime: new Date("2026-04-10T10:00:00Z"),
        depLat: 50,
        depLon: 8,
        arrLat: 48,
        arrLon: 11,
      },
    });
    const file = async (name: string, format: string, body: string | null) => {
      const storedName = `zc-clock-${Date.now()}-${name}`;
      if (body !== null) {
        fs.writeFileSync(documentPath(storedName), body);
        stored.push(storedName);
      }
      const doc = await prisma.document.create({
        data: {
          userId,
          storedName,
          mimetype: "text/plain",
          sizeBytes: 1,
          sha256: storedName,
          format,
        },
      });
      await prisma.documentLink.create({
        data: { documentId: doc.id, flightId: flight.id, role: "primary", provenance: "user" },
      });
    };
    await file("text", "emailText", "Flug XX 2192 Abflug 12:10 Uhr, Gate schliesst 11:30");
    await file("missing", "emailText", null);
    await file("image", "image", "not text");
    const clocks = await legacyDocumentClocks(userId, [{ id: flight.id, flightNumber: "XX2192" }]);
    expect(clocks.get(flight.id)).toEqual(["11:30", "12:10"]);
  });
});
