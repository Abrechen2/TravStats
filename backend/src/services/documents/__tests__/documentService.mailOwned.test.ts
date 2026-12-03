import fs from "fs";

import { prisma } from "../../../db";
import { hashPassword } from "../../../utils/password";
import { documentPath } from "../documentStore";
import {
  UNLINKED_TTL_DAYS,
  createDocument,
  listUnfiledDocuments,
  sweepDocuments,
} from "../documentService";

const PREFIX = `doc-mailowned-${Date.now()}`;
const PDF = (tag: string): Buffer => Buffer.from(`%PDF-1.4\n% ${tag}\n%%EOF`);

describe("kept mail originals owned by a mail-import result are not unfiled", () => {
  let userId: string;
  let sourceId: string;
  const ids: Record<string, string> = {};

  const make = async (tag: string): Promise<string> => {
    const { document } = await createDocument({
      userId,
      buffer: PDF(`${PREFIX}-${tag}`),
      originalName: `${tag}.pdf`,
      mimeType: "application/pdf",
    } as Parameters<typeof createDocument>[0]);
    return document.id;
  };

  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: { username: PREFIX, passwordHash: await hashPassword("password123") },
      })
    ).id;
    sourceId = (
      await prisma.mailIntakeSource.create({
        data: { userId, kind: "imap_folder", host: "h", port: 993, username: "u" },
      })
    ).id;
    for (const tag of ["open", "resolved", "viaMessage", "plain"]) ids[tag] = await make(tag);
    await prisma.mailImportResult.create({
      data: { userId, state: "new", documentId: ids.open },
    });
    await prisma.mailImportResult.create({
      data: { userId, state: "recorded", resolution: "create", documentId: ids.resolved },
    });
    const message = await prisma.mailIntakeMessage.create({
      data: {
        sourceId,
        userId,
        messageId: `${PREFIX}@x`,
        uid: 1,
        status: "proposed",
        documentId: ids.viaMessage,
      },
    });
    await prisma.mailImportResult.create({
      data: { userId, state: "new", messageId: message.id },
    });
    const old = new Date(Date.now() - (UNLINKED_TTL_DAYS + 5) * 86_400_000);
    await prisma.document.updateMany({
      where: { id: { in: Object.values(ids) } },
      data: { unlinkedAt: old },
    });
  });

  afterAll(async () => {
    const rows = await prisma.document.findMany({ where: { userId } });
    for (const row of rows) fs.rmSync(documentPath(row.storedName), { force: true });
    await prisma.user.delete({ where: { id: userId } });
  });

  it("does not list a document owned by an open or resolved result, but lists a truly unfiled one", async () => {
    const listed = (await listUnfiledDocuments(userId)).map((d) => d.id);
    expect(listed).toEqual([ids.plain]);
  });

  it("sweep leaves result-owned documents alone and still removes the unfiled one", async () => {
    await sweepDocuments(new Date(), async () => 2 * 60 * 60 * 1000);
    for (const tag of ["open", "resolved", "viaMessage"]) {
      expect(await prisma.document.findUnique({ where: { id: ids[tag] } })).not.toBeNull();
    }
    expect(await prisma.document.findUnique({ where: { id: ids.plain } })).toBeNull();
  });
});
