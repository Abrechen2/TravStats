import bcrypt from "bcrypt";

// Hash produced by bcrypt 5.1 (cost 10) before the bump to bcrypt 6 for the
// audit fix. A major bump that silently changed the hash format would lock
// every existing account out, so this pins the stored shape.
const HASH_FROM_BCRYPT_5 = "$2b$10$isKCJemKtK3NHwFF8oax5efn.mq5jvkJAC0gH4w2d5FyQATFgvdg2";

describe("bcrypt 6 keeps hashes written by bcrypt 5 valid", () => {
  it("verifies a bcrypt 5 hash and rejects a wrong password", async () => {
    expect(await bcrypt.compare("correct horse battery staple", HASH_FROM_BCRYPT_5)).toBe(true);
    expect(await bcrypt.compare("wrong password", HASH_FROM_BCRYPT_5)).toBe(false);
  });

  it("still writes the $2b$ format", async () => {
    expect(await bcrypt.hash("x", 4)).toMatch(/^\$2b\$04\$/);
  });
});
