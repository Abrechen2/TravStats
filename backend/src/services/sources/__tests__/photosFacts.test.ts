import { prisma } from "../../../db";
import { ensureAdminSettingsRow } from "../../adminSettingsRow";
import { encryptApiKey } from "../../../utils/encryption";
import { hashPassword } from "../../../utils/password";
import { loadSourcesFacts } from "../facts";
import { buildSourceCards } from "../cards";

/**
 * Codex review of the sources overview: the photo fact counted only an account's OWN
 * credentials, so a shared instance library the account may use read "no photos connected",
 * and one it may not use read the same instead of "not available to this account".
 */
describe("sources overview: the instance photo library", () => {
  const ids: string[] = [];
  let adminBefore: Record<string, unknown> | null = null;
  let grantedId: string;
  let strangerId: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({
      where: { username: { in: ["photoFactsGranted", "photoFactsStranger"] } },
    });
    const mk = async (username: string, allow: boolean) =>
      (
        await prisma.user.create({
          data: {
            username,
            passwordHash: await hashPassword("password123"),
            allowGlobalPhotoLibrary: allow,
          },
        })
      ).id;
    grantedId = await mk("photoFactsGranted", true);
    strangerId = await mk("photoFactsStranger", false);
    ids.push(grantedId, strangerId);
    const rowId = await ensureAdminSettingsRow();
    adminBefore = (await prisma.adminSettings.findUniqueOrThrow({
      where: { id: rowId },
      select: { globalImmichBaseUrl: true, globalImmichApiKey: true },
    })) as Record<string, unknown>;
    await prisma.adminSettings.update({
      where: { id: rowId },
      data: {
        globalImmichBaseUrl: "http://immich.invalid",
        globalImmichApiKey: encryptApiKey("instance-immich-key"),
      },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    if (adminBefore) {
      await prisma.adminSettings.update({
        where: { id: await ensureAdminSettingsRow() },
        data: adminBefore,
      });
    }
  });

  const photoCard = async (userId: string) => {
    const facts = await loadSourcesFacts(userId, false);
    return buildSourceCards(facts).find((c) => c.id === "photos");
  };

  it("an account with the grant sees the shared library as connected", async () => {
    expect(await photoCard(grantedId)).toMatchObject({ state: "ready" });
  });

  it("an account without the grant is told the library is not available to it", async () => {
    expect(await photoCard(strangerId)).toMatchObject({
      state: "idle",
      idleReason: "reason.photos.notAvailable",
    });
  });
});
