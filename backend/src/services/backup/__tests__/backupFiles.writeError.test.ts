import fs from "fs";
import * as os from "os";
import * as path from "path";

import { writeFinalArchive } from "../backupFiles";

/**
 * forgejo#356: the archive's file stream had no 'error' listener, so ENOSPC
 * during a scheduled backup was an uncaught exception that exited the server.
 * The write error must reject, so the backup is marked failed instead.
 */
describe("the final backup archive", () => {
  it.each(["database.sql", "uploads.tar.gz"])(
    "rejects a missing %s even if the destination can be written",
    async (missing) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-incomplete-"));
      const sql = path.join(dir, "database.sql");
      const uploads = path.join(dir, "uploads.tar.gz");
      try {
        fs.writeFileSync(missing === "database.sql" ? uploads : sql, "test part");
        await expect(
          writeFinalArchive(path.join(dir, "result"), sql, uploads, {}, "ab".repeat(32))
        ).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  // /dev/full answers every write with ENOSPC, the real failure, no mock needed.
  const itOnLinux = fs.existsSync("/dev/full") ? it : it.skip;
  itOnLinux(
    "rejects when the output file cannot be written (ENOSPC) instead of throwing uncaught",
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-enospc-"));
      const sql = path.join(dir, "database.sql");
      fs.writeFileSync(sql, "select 1;");
      try {
        await expect(writeFinalArchive("/dev/full", sql, sql, {}, "ab".repeat(32))).rejects.toThrow(
          /ENOSPC/
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  itOnLinux("closes both active sources before the caller cleans up after ENOSPC", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-late-error-"));
    const sql = path.join(dir, "database.sql");
    const uploads = path.join(dir, "uploads.tar.gz");
    fs.writeFileSync(sql, "select 1;");
    fs.writeFileSync(uploads, Buffer.alloc(1024 * 1024));
    const read = jest.spyOn(fs, "createReadStream");
    try {
      await expect(
        writeFinalArchive("/dev/full", sql, uploads, {}, "ab".repeat(32))
      ).rejects.toMatchObject({
        code: "ENOSPC",
      });
      const inputs = read.mock.results.map((result) => result.value as fs.ReadStream);
      expect(inputs).toHaveLength(2);
      expect(inputs.every((input) => input.closed)).toBe(true);
    } finally {
      read.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails if a source vanishes between stat and opening the stream", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-read-error-"));
    const sql = path.join(dir, "database.sql");
    fs.writeFileSync(sql, "select 1;");
    const realRead = fs.createReadStream;
    const read = jest
      .spyOn(fs, "createReadStream")
      .mockImplementationOnce(() => realRead(path.join(dir, "vanished.sql")));
    try {
      await expect(
        writeFinalArchive(path.join(dir, "result"), sql, sql, {}, "ab".repeat(32))
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      read.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  itOnLinux(
    "does not leave an uncaught error when the destination is full and a source is missing",
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-late-error-"));
      const sql = path.join(dir, "database.sql");
      fs.writeFileSync(sql, "select 1;");
      const uncaught: Error[] = [];
      const onUncaught = (err: Error) => uncaught.push(err);
      // Jest installs its own handlers; ours runs in addition and records.
      process.on("uncaughtException", onUncaught);
      try {
        // Original worker-crash scenario. Preflight must reject without leaving
        // a lazy reader that can emit another error after cleanup.
        await expect(
          writeFinalArchive("/dev/full", sql, path.join(dir, "missing.tar.gz"), {}, "ab".repeat(32))
        ).rejects.toThrow();
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(uncaught).toEqual([]);
      } finally {
        process.off("uncaughtException", onUncaught);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  );
});
