/**
 * An interactive transaction that has to wait for a pooled connection must not
 * give up after Prisma's default 2 s `maxWait`. Under CI's `connection_limit=5`
 * that default failed share writes with P2028 before they started
 * (railConnection.test.ts, ferry.pairLine.test.ts, the lodging revert), and a
 * busy server would answer the same request with a 500.
 */
import { createPrismaClient } from "../prismaClient";

const HOLD_MS = 3_000;

function singleConnectionUrl(): string {
  const url = (process.env.DATABASE_URL ?? "").replace(/([?&])connection_limit=\d+&?/, "$1");
  const trimmed = url.replace(/[?&]$/, "");
  return `${trimmed}${trimmed.includes("?") ? "&" : "?"}connection_limit=1`;
}

describe("createPrismaClient transaction defaults", () => {
  it("lets a transaction wait longer than 2 s for the only connection", async () => {
    const client = createPrismaClient({ url: singleConnectionUrl() });
    try {
      const holder = client.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SELECT pg_sleep(${HOLD_MS / 1000})`);
        },
        { timeout: HOLD_MS + 5_000 }
      );
      // Give the holder the single connection first.
      await new Promise((resolve) => setTimeout(resolve, 200));
      const waiter = client.$transaction(async (tx) => tx.$queryRawUnsafe("SELECT 1"), {
        timeout: 5_000,
      });
      await expect(Promise.all([holder, waiter])).resolves.toBeDefined();
    } finally {
      await client.$disconnect();
    }
  }, 20_000);
});
