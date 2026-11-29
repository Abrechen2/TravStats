/** Reads the kept original of a mail (its Document's stored bytes). */
import fsp from "fs/promises";

import { prisma } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import { documentPath } from "../documents/documentStore";

export async function readKept(userId: string, documentId: string): Promise<Buffer> {
  const document = await prisma.document.findFirst({
    where: { id: documentId, userId },
    select: { storedName: true },
  });
  try {
    if (!document) throw new Error("missing");
    return await fsp.readFile(documentPath(document.storedName));
  } catch {
    throw new AppError("The kept original is gone", 409, "MAIL_DOCUMENT_GONE");
  }
}
