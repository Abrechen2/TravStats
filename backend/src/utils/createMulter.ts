import multer from "multer";

/**
 * The one place a multer instance is built (forgejo#485).
 *
 * busboy decodes a part's `filename` as latin1 unless told otherwise, so a
 * browser's UTF-8 `Fähre.pdf` arrived as `FÃ¤hre.pdf` in every upload that did
 * not set `defParamCharset`. Browsers and the Companion send UTF-8 bytes, so
 * that is the default here; `createMulter.test.ts` fails on a raw `multer(`.
 */
export function createMulter(options: multer.Options): multer.Multer {
  return multer({ defParamCharset: "utf8", ...options });
}
