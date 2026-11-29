import express from "express";
import request from "supertest";
import { Readable } from "node:stream";
import type { PhotoSourceProvider, PhotoSourceStream } from "../../photoSource/types";
import { streamAsset } from "../assetStream";

// A small cap, so "the source ignored the range and it starts late" fits in a test body.
jest.mock("../byteRange", () => ({
  ...jest.requireActual("../byteRange"),
  LOCAL_SLICE_START_CAP: 4,
}));

/**
 * Ranges through the photo proxies (security review 2026-11-29): the range goes to the source,
 * a 206 is passed through only when it answers what was asked, and a source that ignores the
 * range is sliced locally only from the body's first bytes — never read-and-discarded further.
 */
const BODY = "0123456789";

function appWith(answer: (range: string | undefined) => PhotoSourceStream) {
  const asked: (string | undefined)[] = [];
  const source = {
    kind: "immich",
    streamOriginal: async (_id: string, range?: string) => {
      asked.push(range);
      return answer(range);
    },
    streamThumbnail: async () => answer(undefined),
  } as unknown as PhotoSourceProvider;
  const app = express();
  app.get("/a", (req, res) => {
    void streamAsset(res, source, "id", "original", '"e"', req.headers.range);
  });
  return { app, asked };
}

const get = (app: express.Express, range: string) =>
  request(app)
    .get("/a")
    .set("Range", range)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });

const whole = (): PhotoSourceStream => ({
  stream: Readable.from([Buffer.from(BODY)]),
  contentType: "video/mp4",
  contentLength: BODY.length,
});

describe("byte ranges through the photo proxy", () => {
  it("forwards the bounded range and passes the source's 206 through", async () => {
    const { app, asked } = appWith(() => ({
      stream: Readable.from([Buffer.from("abcd")]),
      contentType: "video/mp4",
      contentLength: 4,
      range: { kind: "partial", start: 1000, end: 1003, total: 50_000_000 },
    }));
    const res = await get(app, "bytes=1000-1003");
    expect(asked).toEqual(["bytes=1000-1003"]);
    expect(res.status).toBe(206);
    expect(res.headers["content-range"]).toBe("bytes 1000-1003/50000000");
    expect(res.headers["cache-control"]).toMatch(/^private/);
    expect((res.body as Buffer).toString()).toBe("abcd");
  });

  it("bounds an open range before it leaves", async () => {
    const { app, asked } = appWith(() => ({
      ...whole(),
      range: { kind: "partial", start: 0, end: 9, total: 10 },
    }));
    await get(app, "bytes=0-");
    expect(asked).toEqual([`bytes=0-${8 * 1024 * 1024 - 1}`]);
  });

  it("refuses a 206 that answers another range than was asked", async () => {
    const { app } = appWith(() => ({
      ...whole(),
      range: { kind: "partial", start: 0, end: 9, total: 10 },
    }));
    expect((await get(app, "bytes=5-6")).status).toBe(502);
  });

  it("answers 416 when the source does, and when the range lies past the end", async () => {
    const { app } = appWith(() => ({
      ...whole(),
      range: { kind: "unsatisfiable", total: 10 },
    }));
    const res = await get(app, "bytes=50-");
    expect(res.status).toBe(416);
    expect(res.headers["content-range"]).toBe("bytes */10");
    const ignoring = appWith(whole);
    expect((await get(ignoring.app, "bytes=50-")).status).toBe(416);
  });

  it("a source that ignores the range: an early range is cut here, a late one is answered whole", async () => {
    const early = appWith(whole);
    const cut = await get(early.app, "bytes=2-3");
    expect(cut.status).toBe(206);
    expect((cut.body as Buffer).toString()).toBe("23");
    const late = appWith(whole);
    const full = await get(late.app, "bytes=6-7");
    expect(full.status).toBe(200);
    expect((full.body as Buffer).toString()).toBe(BODY);
  });
});
