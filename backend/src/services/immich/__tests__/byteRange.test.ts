import { Readable } from "node:stream";
import { MAX_RANGE_BYTES, parseByteRange, sliceStream } from "../byteRange";

/** Byte ranges for the photo/video proxies: what iPad Safari needs to play a video. */
describe("byte ranges", () => {
  it("reads a closed, an open and a suffix range, and bounds a long one", () => {
    expect(parseByteRange("bytes=0-1", 100)).toEqual({ start: 0, end: 1 });
    expect(parseByteRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=0-500", 100)).toEqual({ start: 0, end: 99 });
    const big = 100 * MAX_RANGE_BYTES;
    expect(parseByteRange("bytes=0-", big)).toEqual({ start: 0, end: MAX_RANGE_BYTES - 1 });
  });

  it("is unsatisfiable past the end or backwards, and absent for anything else", () => {
    expect(parseByteRange("bytes=100-", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=5-2", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-0", 100)).toBe("unsatisfiable");
    expect(parseByteRange(undefined, 100)).toBeNull();
    expect(parseByteRange("bytes=0-1,5-6", 100)).toBeNull();
    expect(parseByteRange("items=0-1", 100)).toBeNull();
  });

  it("cuts exactly the range across chunk borders", async () => {
    const source = Readable.from([Buffer.from("abc"), Buffer.from("defg"), Buffer.from("hij")]);
    const out: Buffer[] = [];
    for await (const c of sliceStream(source, { start: 2, end: 7 })) out.push(c);
    expect(Buffer.concat(out).toString()).toBe("cdefgh");
  });
});
