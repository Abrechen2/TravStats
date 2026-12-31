import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import fs from "fs";
import path from "path";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";

/**
 * forgejo#485: busboy reads a multipart `filename` as latin1 unless the multer
 * instance says otherwise, so a browser's UTF-8 `Fähre.pdf` was stored as
 * `FÃ¤hre.pdf`. One real upload per path that keeps the name.
 */
const NAME = "Fähre Übersee – Größe.pdf";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

describe("multer uploads keep a UTF-8 file name (forgejo#485)", () => {
  const username = `charset485-${Date.now()}`;
  let userId: string;
  let cookie: string;

  beforeAll(async () => {
    const u = await prisma.user.create({
      data: { username, passwordHash: await hashPassword("password123") },
    });
    userId = u.id;
    cookie = `auth_token=${generateToken(u.id)}`;
  });

  afterAll(async () => {
    await prisma.document.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("POST /documents stores an umlaut name as sent, not as latin1 mojibake", async () => {
    const res = await request(app)
      .post("/api/v1/documents")
      .set("Cookie", cookie)
      .field("clientDocumentId", "charset-1")
      .field("format", "pdf")
      .field("source", "companion")
      .attach("file", Buffer.from("%PDF-1.4\n% charset\n%%EOF"), {
        filename: NAME,
        contentType: "application/pdf",
      });
    expect(res.status).toBe(201);
    const row = await prisma.document.findFirstOrThrow({ where: { userId } });
    expect(row.originalName).toBe(NAME);
  });

  it("POST /uploads/receipt keeps an umlaut name on the kept original", async () => {
    await prisma.document.deleteMany({ where: { userId } });
    const res = await request(app)
      .post("/api/v1/uploads/receipt")
      .set("Cookie", cookie)
      .attach("receipt", PNG, { filename: "Fähre.png", contentType: "image/png" });
    expect(res.status).toBe(201);
    const row = await prisma.document.findFirstOrThrow({ where: { userId } });
    expect(row.originalName).toBe("Fähre.png");
  });

  it("no multer instance is built outside createMulter", () => {
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "__tests__") walk(p);
        } else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) {
          if (/\bmulter\(/.test(fs.readFileSync(p, "utf8")) && !p.endsWith("createMulter.ts"))
            offenders.push(p);
        }
      }
    };
    walk(path.join(__dirname, "../.."));
    expect(offenders).toEqual([]);
  });
});
