import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { sanitizeMailHtml } from "../../services/mailIntake/results/mailView";
import { createDocument } from "../../services/documents/documentService";

/** GET /mail-intake/results/:id/mail — the original mail for the result overlay. */
describe("mail import results — the original mail of a result", () => {
  const prefix = `mrv-${Date.now()}`;
  const API = "/api/v1/mail-intake";
  let userId: string;
  let otherId: string;
  let cookie: string;
  let otherCookie: string;
  let htmlResult: string;
  let textResult: string;
  let noDocResult: string;

  const eml = (body: string, type = "text/html") =>
    Buffer.from(
      `From: Air <a@air.example>\r\nSubject: Your booking\r\nDate: Tue, 01 Jul 2025 10:00:00 +0000\r\n` +
        `Content-Type: ${type}; charset=utf-8\r\n\r\n${body}\r\n`
    );

  async function result(buffer: Buffer | null): Promise<string> {
    let documentId: string | null = null;
    if (buffer) {
      const { document } = await createDocument({
        userId,
        buffer,
        originalName: "m.eml",
        declaredFormat: "eml",
        source: "mail",
      });
      documentId = document.id;
    }
    return (await prisma.mailImportResult.create({ data: { userId, state: "new", documentId } }))
      .id;
  }

  const get = (id: string, c = cookie) =>
    request(app).get(`${API}/results/${id}/mail`).set("Cookie", c);

  beforeAll(async () => {
    const passwordHash = await hashPassword("password123");
    userId = (
      await prisma.user.create({ data: { username: `${prefix}-u`, passwordHash, isActive: true } })
    ).id;
    otherId = (
      await prisma.user.create({ data: { username: `${prefix}-o`, passwordHash, isActive: true } })
    ).id;
    cookie = `auth_token=${generateToken(userId)}`;
    otherCookie = `auth_token=${generateToken(otherId)}`;
    htmlResult = await result(
      eml(
        `<p onclick="x()">Flight <b>LH 1</b></p><script>alert(1)</script>` +
          `<img src="https://track.example/p.gif" alt="">` +
          `<iframe src="https://evil.example"></iframe><form action="/x"><p>Seat 12A</p><input name="a"></form>` +
          `<a href="javascript:alert(1)">bad</a><a href="https://ok.example/x">ok</a>` +
          `<div style="background:url(https://track.example/b.png)">styled</div>`
      )
    );
    textResult = await result(eml("Plain body line", "text/plain"));
    noDocResult = await result(null);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
  });

  it("returns subject, sender, date and a sanitised html with no remote content", async () => {
    const res = await get(htmlResult);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.subject).toBe("Your booking");
    expect(res.body.from).toContain("a@air.example");
    expect(res.body.date).toBe("2025-07-01T10:00:00.000Z");
    const html: string = res.body.html;
    expect(html).toContain("Flight");
    expect(html).toContain("Seat 12A");
    expect(html).toContain("Content-Security-Policy");
    expect(html).not.toMatch(
      /<script|<iframe|<form|<input|<img|onclick|track\.example|javascript:/i
    );
    expect(html).toContain('href="https://ok.example/x"');
  });

  it("keeps safe table formatting and escapes image descriptions as text", () => {
    const html = sanitizeMailHtml(
      '<table><tr><td colspan="2" style="color:navy">Ferry &amp; hotel</td></tr></table>' +
        '<img alt="&lt;map&gt;" src="https://images.example/map">' +
        '<a href="mailto:booking@example.com">Contact</a>'
    );
    expect(html).toContain('colspan="2" style="color:navy"');
    expect(html).toContain("Ferry &amp; hotel");
    expect(html).toContain("[&lt;map&gt;]");
    expect(html).not.toContain("images.example");
    expect(html).toContain('rel="noreferrer noopener" target="_blank"');
  });

  it("falls back to the text view when the document is too deeply nested", () => {
    expect(sanitizeMailHtml("<div>".repeat(150) + "Text" + "</div>".repeat(150))).toBeNull();
  });

  it("answers plain text without html when the mail has no html part", async () => {
    const res = await get(textResult);
    expect(res.status).toBe(200);
    expect(res.body.text).toBe("Plain body line");
    expect(res.body.html).toBeUndefined();
  });

  it("drops the html when sanitising leaves nothing readable, so the text shows instead", async () => {
    const id = await result(eml('<img src="https://track.example/p.gif">'));
    const res = await get(id);
    expect(res.status).toBe(200);
    expect(res.body.html).toBeUndefined();
  });

  it("is a 404 for another account's result", async () => {
    const res = await get(htmlResult, otherCookie);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("MAIL_RESULT_NOT_FOUND");
  });

  it("is a 404 with its own code when the result has no kept mail", async () => {
    const res = await get(noDocResult);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("MAIL_DOCUMENT_GONE");
  });
});
