import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { writeFinalArchive } from "../backupFiles";

/**
 * forgejo#356: the archive's file stream had no 'error' listener, so ENOSPC
 * during a scheduled backup was an uncaught exception that exited the server.
 * The write error must reject, so the backup is marked failed instead.
 */
describe("the final backup archive", () => {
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

  itOnLinux(
    "does not crash the process when the archiver errors after the write already failed",
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-late-error-"));
      const sql = path.join(dir, "database.sql");
      fs.writeFileSync(sql, "select 1;");
      const uncaught: Error[] = [];
      const onUncaught = (err: Error) => uncaught.push(err);
      // Jest installs its own handlers; ours runs in addition and records.
      process.on("uncaughtException", onUncaught);
      try {
        // The uploads part is missing, so archiver reports ENOENT for it AFTER
        // pipeline has already settled on ENOSPC; with no 'error' listener left
        // that second event used to exit the server (the CI worker crashed with
        // "child process exceptions", and the backup directory vanishing under
        // a failed backup's cleanup does the same).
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
