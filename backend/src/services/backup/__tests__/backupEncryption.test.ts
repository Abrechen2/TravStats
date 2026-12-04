import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/**
 * The whole instance backup is encrypted (owner decision 2026-12-04, M3 of the
 * sources security review). Before: the archive on the WebDAV share held the
 * database dump and every upload in clear. These drive the real backup and
 * restore code paths around the cipher:
 *
 * - a new archive is encrypted and unpacks again with the instance key;
 * - a backup whose key cannot be read fails visibly instead of writing plaintext;
 * - a restore with a missing or wrong recovery key, or of a damaged archive, is
 *   refused before tar runs, before the safety backup and before any write;
 * - an old plain archive still unpacks and restores as before.
 *
 * Paths that would replay the dump need psql and are covered by
 * `restoreRecoveryKey.test.ts` / `restoreRoundTrip.test.ts`.
 */

const describeOnPosix = process.platform === "win32" ? describe.skip : describe;

const KEY_A = "a1".repeat(32);
const KEY_B = "b2".repeat(32);
const KEY_C = "c3".repeat(32);

type Modules = {
  files: typeof import("../backupFiles");
  extract: typeof import("../archiveExtract");
  crypto: typeof import("../archiveCrypto");
  restore: typeof import("../backupRestore");
  service: typeof import("../../backupService");
  encryptionKey: typeof import("../../../utils/encryptionKey");
  prisma: typeof import("../../../db").prisma;
};

describeOnPosix("encrypted instance backups", () => {
  const originalEnv = { ...process.env };
  let workDir: string;
  let keyFile: string;
  let m: Modules;

  /** database.sql + uploads.tar.gz + metadata.json, as createBackup builds them. */
  function writeParts(dir: string, sql = "SELECT 1;\n"): { sql: string; uploads: string } {
    fs.mkdirSync(dir, { recursive: true });
    const sqlPath = path.join(dir, "database.sql");
    fs.writeFileSync(sqlPath, sql);
    const payload = path.join(dir, "payload", "uploads", "receipts");
    fs.mkdirSync(payload, { recursive: true });
    fs.writeFileSync(path.join(payload, "receipt.txt"), "a kept receipt");
    const uploads = path.join(dir, "uploads.tar.gz");
    const tar = spawnSync("tar", ["-czf", uploads, "-C", path.join(dir, "payload"), "uploads"]);
    expect(tar.status).toBe(0);
    return { sql: sqlPath, uploads };
  }

  async function encryptedArchive(name: string, keyHex: string): Promise<string> {
    const parts = writeParts(path.join(workDir, `${name}-parts`), "-- dump with secrets\n");
    const archive = path.join(workDir, `${name}.tar.gz`);
    const fingerprint = (await import("../../../utils/encryption")).encryptionKeyFingerprintFor(
      keyHex
    );
    await m.files.writeFinalArchive(
      archive,
      parts.sql,
      parts.uploads,
      { instanceName: "test", encryptionKeyFingerprint: fingerprint },
      keyHex
    );
    return archive;
  }

  async function backupRow(archivePath: string): Promise<string> {
    const row = await m.prisma.backup.create({
      data: { status: "completed", backupPath: archivePath, completedAt: new Date() },
    });
    return row.id;
  }

  beforeAll(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-encryption-"));
    const secretsDir = path.join(workDir, "secrets");
    fs.mkdirSync(secretsDir);
    keyFile = path.join(secretsDir, "encryption.key");
    fs.writeFileSync(keyFile, KEY_A, { mode: 0o600 });
    process.env.SECRETS_DIR = secretsDir;
    process.env.BACKUP_PATH = path.join(workDir, "backups");
    delete process.env.ENCRYPTION_KEY;
    jest.resetModules();
    m = {
      files: await import("../backupFiles"),
      extract: await import("../archiveExtract"),
      crypto: await import("../archiveCrypto"),
      restore: await import("../backupRestore"),
      service: await import("../../backupService"),
      encryptionKey: await import("../../../utils/encryptionKey"),
      prisma: (await import("../../../db")).prisma,
    };
    expect(m.encryptionKey.activeEncryptionKeyHex()).toBe(KEY_A);
  });

  afterAll(async () => {
    await m?.prisma.backup.deleteMany({ where: { backupPath: { startsWith: workDir } } });
    await m?.prisma.$disconnect();
    process.env = originalEnv;
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  afterEach(() => jest.restoreAllMocks());

  it("round trip: a new archive is encrypted and unpacks to the original parts", async () => {
    const archive = await encryptedArchive("own", KEY_A);
    const bytes = fs.readFileSync(archive);
    expect(m.crypto.hasArchiveMagic(bytes)).toBe(true);
    expect(bytes.includes(Buffer.from("dump with secrets"))).toBe(false);

    const decryption = await m.extract.archiveDecryption(archive, undefined);
    expect(decryption.decryptKeyHex).toBe(KEY_A);
    const out = path.join(workDir, "own-out");
    fs.mkdirSync(out);
    await m.extract.extractBackupArchive(archive, out, decryption.decryptKeyHex);
    expect(fs.readFileSync(path.join(out, "database.sql"), "utf-8")).toBe("-- dump with secrets\n");
    expect(fs.readFileSync(path.join(out, "uploads.tar.gz"))).toEqual(
      fs.readFileSync(path.join(workDir, "own-parts", "uploads.tar.gz"))
    );
    expect(JSON.parse(fs.readFileSync(path.join(out, "metadata.json"), "utf-8"))).toMatchObject({
      instanceName: "test",
    });
    expect(await m.restore.inspectRestoreArchive(out, "full")).toEqual([]);
  });

  it("a backup whose key cannot be read fails visibly and writes no plaintext", async () => {
    const database = await import("../backupDatabase");
    const dump = jest.spyOn(database, "createDatabaseDump").mockResolvedValue(undefined);
    jest.spyOn(m.encryptionKey, "activeEncryptionKeyHex").mockImplementation(() => {
      throw new Error("no usable encryption key");
    });
    await expect(m.service.createBackup({ type: "full" })).rejects.toMatchObject({
      code: "BACKUP_ENCRYPTION_KEY_MISSING",
    });
    expect(dump).not.toHaveBeenCalled();
    const row = await m.prisma.backup.findFirstOrThrow({ orderBy: { startedAt: "desc" } });
    expect(row.status).toBe("failed");
    expect(row.errorCode).toBe("BACKUP_ENCRYPTION_KEY_MISSING");
    expect(row.errorMessage).not.toMatch(/[0-9a-f]{64}/i);
    expect(fs.existsSync(row.backupPath as string)).toBe(false);
    await m.prisma.backup.delete({ where: { id: row.id } });
  });

  it("createBackup writes an encrypted archive and records that in its row", async () => {
    const database = await import("../backupDatabase");
    jest
      .spyOn(database, "createDatabaseDump")
      .mockImplementation(async (out: string) => fs.writeFileSync(out, "-- dump: secret rows\n"));
    const id = await m.service.createBackup({ type: "full" });
    const row = await m.prisma.backup.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("completed");
    expect(m.extract.plainArchivePolicy(row.metadata, false).expectEncrypted).toBe(true);
    const bytes = fs.readFileSync(row.backupPath as string);
    expect(m.crypto.hasArchiveMagic(bytes)).toBe(true);
    expect(bytes.includes(Buffer.from("secret rows"))).toBe(false);
    const out = path.join(workDir, "created-out");
    fs.mkdirSync(out);
    await m.extract.extractBackupArchive(row.backupPath as string, out, KEY_A);
    expect(fs.readFileSync(path.join(out, "database.sql"), "utf-8")).toBe("-- dump: secret rows\n");
    await m.prisma.backup.delete({ where: { id } });
  });

  it("a missing tar fails the extraction as an error instead of an unhandled rejection", async () => {
    const archive = await encryptedArchive("no-tar", KEY_A);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const out = path.join(workDir, "no-tar-out");
      fs.mkdirSync(out);
      await expect(
        m.extract.extractBackupArchive(archive, out, KEY_A, path.join(workDir, "no-such-tar"))
      ).rejects.toMatchObject({ code: "ENOENT" });
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });

  describe("a restore refuses before it writes anything", () => {
    /** How often the archive was unpacked (decrypted) at all. */
    const tarRuns = () => {
      const extract = jest.spyOn(m.extract, "extractBackupArchive");
      return () => extract.mock.calls.length;
    };

    it("another instance's archive without its recovery key: RESTORE_ARCHIVE_KEY_REQUIRED", async () => {
      const id = await backupRow(await encryptedArchive("foreign", KEY_B));
      const safety = jest.fn(async () => "safety");
      const tars = tarRuns();
      await expect(
        m.restore.restoreBackup(id, { scope: "full", createBackupBefore: true }, safety)
      ).rejects.toMatchObject({ code: "RESTORE_ARCHIVE_KEY_REQUIRED", statusCode: 409 });
      // Not even "restore without the key" is offered: nothing could be read.
      await expect(
        m.restore.restoreBackup(
          id,
          { scope: "full", createBackupBefore: true, acceptEncryptionKeyChange: true },
          safety
        )
      ).rejects.toMatchObject({ code: "RESTORE_ARCHIVE_KEY_REQUIRED" });
      expect(tars()).toBe(0);
      expect(safety).not.toHaveBeenCalled();
    });

    it("a wrong recovery key: RESTORE_RECOVERY_KEY_WRONG, key file unchanged", async () => {
      const id = await backupRow(await encryptedArchive("foreign-wrong", KEY_B));
      const safety = jest.fn(async () => "safety");
      const tars = tarRuns();
      await expect(
        m.restore.restoreBackup(
          id,
          { scope: "full", createBackupBefore: true, recoveryKey: KEY_C },
          safety
        )
      ).rejects.toMatchObject({ code: "RESTORE_RECOVERY_KEY_WRONG" });
      expect(tars()).toBe(0);
      expect(safety).not.toHaveBeenCalled();
      expect(fs.readFileSync(keyFile, "utf-8")).toBe(KEY_A);
    });

    it("the right recovery key opens another instance's archive", async () => {
      const archive = await encryptedArchive("foreign-right", KEY_B);
      const grouped = KEY_B.toUpperCase().match(/.{4}/g)!.join(" ");
      const decryption = await m.extract.archiveDecryption(archive, grouped);
      expect(decryption.decryptKeyHex).toBe(KEY_B);
      const out = path.join(workDir, "foreign-right-out");
      fs.mkdirSync(out);
      await m.extract.extractBackupArchive(archive, out, decryption.decryptKeyHex);
      expect(fs.readFileSync(path.join(out, "database.sql"), "utf-8")).toBe(
        "-- dump with secrets\n"
      );
    });

    it("a plain file swapped in for an archive this instance encrypted: refused", async () => {
      const plainDir = path.join(workDir, "swap-plain");
      const parts = writeParts(plainDir, "DROP TABLE users;\n");
      const forged = path.join(workDir, "swapped.tar.gz");
      const tar = spawnSync("tar", [
        "-czf",
        forged,
        "-C",
        plainDir,
        "database.sql",
        "uploads.tar.gz",
      ]);
      expect(tar.status).toBe(0);
      expect(fs.existsSync(parts.sql)).toBe(true);
      const row = await m.prisma.backup.create({
        data: {
          status: "completed",
          backupPath: forged,
          completedAt: new Date(),
          metadata: { [m.crypto.ARCHIVE_FORMAT_METADATA_KEY]: m.crypto.ENCRYPTED_ARCHIVE_FORMAT },
        },
      });
      const safety = jest.fn(async () => "safety");
      const tars = tarRuns();
      await expect(
        m.restore.restoreBackup(row.id, { scope: "full", createBackupBefore: true }, safety)
      ).rejects.toMatchObject({ code: "RESTORE_ARCHIVE_DECRYPT_FAILED" });
      // Not even the legacy confirmation lets a swapped file through.
      await expect(
        m.restore.restoreBackup(
          row.id,
          { scope: "full", createBackupBefore: true, acceptUnencryptedArchive: true },
          safety
        )
      ).rejects.toMatchObject({ code: "RESTORE_ARCHIVE_DECRYPT_FAILED" });
      expect(tars()).toBe(0);
      expect(safety).not.toHaveBeenCalled();
    });

    it("a flipped byte in the archive: RESTORE_ARCHIVE_DECRYPT_FAILED, no safety backup, temp dir gone", async () => {
      const archive = await encryptedArchive("damaged", KEY_A);
      const bytes = fs.readFileSync(archive);
      bytes[Math.floor(bytes.length / 2)] ^= 0x40;
      fs.writeFileSync(archive, bytes);
      const id = await backupRow(archive);
      const safety = jest.fn(async () => "safety");
      await expect(
        m.restore.restoreBackup(id, { scope: "full", createBackupBefore: true }, safety)
      ).rejects.toMatchObject({ code: "RESTORE_ARCHIVE_DECRYPT_FAILED", statusCode: 400 });
      expect(safety).not.toHaveBeenCalled();
      const { BACKUP_BASE_DIR } = await import("../backupConfig");
      expect(fs.existsSync(path.join(BACKUP_BASE_DIR, "restore-temp"))).toBe(false);
    });
  });

  describe("an old unencrypted archive", () => {
    async function plainArchive(name: string, withDatabase: boolean): Promise<string> {
      const dir = path.join(workDir, `${name}-plain`);
      const parts = writeParts(dir);
      if (!withDatabase) fs.rmSync(parts.sql);
      fs.writeFileSync(path.join(dir, "metadata.json"), JSON.stringify({ instanceName: "old" }));
      const archive = path.join(workDir, `${name}.tar.gz`);
      const members = [
        "uploads.tar.gz",
        "metadata.json",
        ...(withDatabase ? ["database.sql"] : []),
      ];
      expect(spawnSync("tar", ["-czf", archive, "-C", dir, ...members]).status).toBe(0);
      return archive;
    }

    it("still unpacks as before (read-only compatibility)", async () => {
      const archive = await plainArchive("old", true);
      const decryption = await m.extract.archiveDecryption(archive, undefined);
      expect(decryption).toEqual({ decryptKeyHex: null, headerFingerprint: null });
      const out = path.join(workDir, "old-out");
      fs.mkdirSync(out);
      await m.extract.extractBackupArchive(archive, out, null);
      expect(fs.readFileSync(path.join(out, "database.sql"), "utf-8")).toBe("SELECT 1;\n");
      expect(await m.restore.inspectRestoreArchive(out, "full")).toEqual([]);
    });

    it("imported from the share: refused until the admin confirms this one archive", async () => {
      const archive = await plainArchive("old-imported", false);
      const row = await m.prisma.backup.create({
        data: {
          status: "completed",
          backupPath: archive,
          completedAt: new Date(),
          metadata: { source: "webdav", verification: "sha256" },
        },
      });
      const extract = jest.spyOn(m.extract, "extractBackupArchive");
      await expect(
        m.restore.restoreBackup(row.id, { scope: "database", createBackupBefore: false }, jest.fn())
      ).rejects.toMatchObject({ code: "RESTORE_ARCHIVE_UNENCRYPTED", statusCode: 409 });
      expect(extract).not.toHaveBeenCalled();
      // Confirmed: it goes on to the restore's own preflight, as a legacy archive.
      await expect(
        m.restore.restoreBackup(
          row.id,
          { scope: "database", createBackupBefore: false, acceptUnencryptedArchive: true },
          jest.fn()
        )
      ).rejects.toMatchObject({ code: "RESTORE_ARCHIVE_INCOMPLETE" });
      expect(extract).toHaveBeenCalledTimes(1);
    });

    it("a local row from before the update goes through the restore's own preflight, no flag needed", async () => {
      const id = await backupRow(await plainArchive("old-incomplete", false));
      await expect(
        m.restore.restoreBackup(id, { scope: "database", createBackupBefore: false }, jest.fn())
      ).rejects.toMatchObject({ code: "RESTORE_ARCHIVE_INCOMPLETE" });
    });
  });
});
