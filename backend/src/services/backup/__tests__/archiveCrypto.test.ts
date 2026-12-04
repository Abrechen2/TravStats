import * as crypto from "crypto";
import { Readable, Writable } from "stream";
import { pipeline } from "stream/promises";

import {
  ARCHIVE_HEADER_LENGTH,
  createArchiveDecryptor,
  createArchiveEncryptor,
  hasArchiveMagic,
} from "../archiveCrypto";

/**
 * The backup archive is encrypted as it streams (owner decision 2026-12-04,
 * M3 of the sources security review: the archive on the share was the whole
 * instance in clear). These pin the construction: what goes in comes out, and
 * any change to the bytes — one flipped bit, a cut, a swap, an append — is
 * refused instead of handing tar something nobody authenticated.
 */

const KEY = "5a".repeat(32);
const OTHER_KEY = "a5".repeat(32);
const CHUNK = 64;
const TAG = 16;

async function collect(source: Readable, transform: NodeJS.ReadWriteStream): Promise<Buffer> {
  const parts: Buffer[] = [];
  await pipeline(
    source,
    transform,
    new Writable({
      write(chunk: Buffer, _enc, cb) {
        parts.push(chunk);
        cb();
      },
    })
  );
  return Buffer.concat(parts);
}

/** Feeds `data` in uneven pieces, so record boundaries never line up with writes. */
function pieces(data: Buffer, size = 37): Readable {
  const out: Buffer[] = [];
  for (let i = 0; i < data.length; i += size) out.push(data.subarray(i, i + size));
  return Readable.from(out);
}

const encrypt = (plain: Buffer, chunkSize = CHUNK, keyHex = KEY) =>
  collect(pieces(plain), createArchiveEncryptor({ keyHex, chunkSize }));
const decrypt = (sealed: Buffer, keyHex = KEY) =>
  collect(pieces(sealed, 53), createArchiveDecryptor(keyHex));

describe("encrypted backup archive", () => {
  it.each([0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK, 5 * CHUNK + 17])(
    "round trip: %i bytes encrypt and decrypt back to the original",
    async (length) => {
      const plain = crypto.randomBytes(length);
      const sealed = await encrypt(plain);
      expect(hasArchiveMagic(sealed)).toBe(true);
      expect(await decrypt(sealed)).toEqual(plain);
    }
  );

  it("carries no plaintext: the archive's text is not in the file", async () => {
    const plain = Buffer.from(
      '{"instanceName":"Home server","passwordHash":"$argon2id$"}'.repeat(4)
    );
    const sealed = await encrypt(plain);
    expect(sealed.includes(Buffer.from("instanceName"))).toBe(false);
    expect(sealed.includes(Buffer.from("argon2id"))).toBe(false);
  });

  it("two backups of the same data never share a key stream (fresh salt per archive)", async () => {
    const plain = Buffer.alloc(3 * CHUNK, 7);
    const a = await encrypt(plain);
    const b = await encrypt(plain);
    expect(a.subarray(ARCHIVE_HEADER_LENGTH).equals(b.subarray(ARCHIVE_HEADER_LENGTH))).toBe(false);
  });

  it("a wrong key refuses before it yields a byte", async () => {
    const sealed = await encrypt(crypto.randomBytes(200));
    await expect(decrypt(sealed, OTHER_KEY)).rejects.toMatchObject({
      code: "RESTORE_ARCHIVE_DECRYPT_FAILED",
    });
  });

  it("a flipped byte anywhere — header, any record, any tag — is detected", async () => {
    const sealed = await encrypt(crypto.randomBytes(4 * CHUNK + 9));
    // Five records: four full, one short final.
    expect(sealed.length).toBe(ARCHIVE_HEADER_LENGTH + 4 * (CHUNK + TAG) + 9 + TAG);
    for (let i = 0; i < sealed.length; i += 1) {
      const damaged = Buffer.from(sealed);
      damaged[i] ^= 0x01;
      await expect(decrypt(damaged)).rejects.toMatchObject({
        code: "RESTORE_ARCHIVE_DECRYPT_FAILED",
      });
    }
  });

  describe("truncation, reordering and appending", () => {
    let sealed: Buffer;
    const record = (i: number) =>
      sealed.subarray(
        ARCHIVE_HEADER_LENGTH + i * (CHUNK + TAG),
        ARCHIVE_HEADER_LENGTH + (i + 1) * (CHUNK + TAG)
      );
    const header = () => sealed.subarray(0, ARCHIVE_HEADER_LENGTH);

    beforeAll(async () => {
      sealed = await encrypt(crypto.randomBytes(3 * CHUNK + 5));
    });

    const refused = (bytes: Buffer) =>
      expect(decrypt(bytes)).rejects.toMatchObject({ code: "RESTORE_ARCHIVE_DECRYPT_FAILED" });

    it("cut at a record boundary (the last record dropped)", async () => {
      await refused(sealed.subarray(0, ARCHIVE_HEADER_LENGTH + 3 * (CHUNK + TAG)));
    });

    it("cut anywhere", async () => {
      for (let end = 0; end < sealed.length; end += 7) await refused(sealed.subarray(0, end));
    });

    it("header only", async () => {
      await refused(header());
    });

    it("two records swapped", async () => {
      const tail = sealed.subarray(ARCHIVE_HEADER_LENGTH + 3 * (CHUNK + TAG));
      await refused(Buffer.concat([header(), record(1), record(0), record(2), tail]));
    });

    it("a record dropped from the middle", async () => {
      const tail = sealed.subarray(ARCHIVE_HEADER_LENGTH + 3 * (CHUNK + TAG));
      await refused(Buffer.concat([header(), record(0), record(2), tail]));
    });

    it("bytes appended after the last record", async () => {
      await refused(Buffer.concat([sealed, Buffer.from([0])]));
      await refused(Buffer.concat([sealed, record(0)]));
    });

    it("a record from another archive of the same key spliced in", async () => {
      const other = await encrypt(crypto.randomBytes(3 * CHUNK + 5));
      const foreign = other.subarray(ARCHIVE_HEADER_LENGTH, ARCHIVE_HEADER_LENGTH + CHUNK + TAG);
      const tail = sealed.subarray(ARCHIVE_HEADER_LENGTH + CHUNK + TAG);
      await refused(Buffer.concat([header(), foreign, tail]));
    });
  });

  describe("streaming", () => {
    it("emits ciphertext before the input has ended (it does not wait for the whole file)", async () => {
      const encryptor = createArchiveEncryptor({ keyHex: KEY, chunkSize: CHUNK });
      let received = 0;
      encryptor.on("data", (chunk: Buffer) => {
        received += chunk.length;
      });
      for (let i = 0; i < 10; i += 1) encryptor.write(Buffer.alloc(CHUNK, i));
      await new Promise((resolve) => setImmediate(resolve));
      // Nine records are out while the tenth waits for the end of the stream.
      expect(received).toBe(ARCHIVE_HEADER_LENGTH + 9 * (CHUNK + TAG));
      encryptor.end();
      await new Promise((resolve) => encryptor.on("end", resolve));
    });

    it("a 512 MiB backup round-trips with memory bounded far below its size", async () => {
      const total = 512 * 1024 * 1024;
      const piece = 64 * 1024;
      const source = Readable.from(
        (function* () {
          for (let sent = 0; sent < total; sent += piece) yield Buffer.alloc(piece, sent % 251);
        })()
      );
      const plainHash = crypto.createHash("sha256");
      const expectedHash = crypto.createHash("sha256");
      for (let sent = 0; sent < total; sent += piece) {
        expectedHash.update(Buffer.alloc(piece, sent % 251));
      }
      global.gc?.();
      const before = process.memoryUsage();
      let peak = 0;
      let length = 0;
      await pipeline(
        source,
        createArchiveEncryptor({ keyHex: KEY }),
        createArchiveDecryptor(KEY),
        new Writable({
          write(chunk: Buffer, _enc, cb) {
            plainHash.update(chunk);
            length += chunk.length;
            const now = process.memoryUsage();
            peak = Math.max(
              peak,
              now.heapUsed + now.arrayBuffers - before.heapUsed - before.arrayBuffers
            );
            cb();
          },
        })
      );
      expect(length).toBe(total);
      expect(plainHash.digest("hex")).toBe(expectedHash.digest("hex"));
      // A buffered implementation needs ≥ 512 MiB; a streaming one a few chunks
      // plus garbage the collector has not reached yet.
      expect(peak).toBeLessThan(160 * 1024 * 1024);
    }, 120_000);
  });
});
