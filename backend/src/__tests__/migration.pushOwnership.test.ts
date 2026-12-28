import fs from "node:fs";
import path from "node:path";
import { prisma } from "../db";

const sql = fs.readFileSync(
  path.join(
    __dirname,
    "../../prisma/migrations/20261228133801_quarantine_ambiguous_push/migration.sql"
  ),
  "utf8"
);

it("quarantines only repeated delivery addresses and preserves the flag after the other account leaves", async () => {
  await prisma.$transaction(async (tx) => {
    // A temporary table shadows the real one on this connection only.
    await tx.$executeRawUnsafe(`CREATE TEMP TABLE device_push (
      api_token_id text PRIMARY KEY, platform text NOT NULL,
      token text NOT NULL, apns_environment text
    ) ON COMMIT DROP`);
    await tx.$executeRawUnsafe(`INSERT INTO device_push VALUES
      ('a', 'ios', 'same', NULL), ('b', 'ios', 'same', 'production'),
      ('c', 'ios', 'same', 'sandbox'), ('d', 'android', 'same', NULL),
      ('e', 'android', 'other', 'sandbox'), ('f', 'android', 'other', NULL)`);
    for (const statement of sql
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean)) {
      await tx.$executeRawUnsafe(statement);
    }
    const blocked = () => tx.$queryRaw<{ id: string }[]>`
      SELECT api_token_id AS id FROM device_push WHERE needs_registration ORDER BY api_token_id`;
    expect(await blocked()).toEqual([{ id: "a" }, { id: "b" }, { id: "e" }, { id: "f" }]);
    await tx.$executeRaw`DELETE FROM device_push WHERE api_token_id='b'`;
    expect(await blocked()).toEqual([{ id: "a" }, { id: "e" }, { id: "f" }]);
  });
});
