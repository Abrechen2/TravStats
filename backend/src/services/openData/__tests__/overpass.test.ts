jest.mock("../../instanceTuning", () => ({ instanceTuning: jest.fn() }));
jest.mock("../../externalServices/egress", () => ({ egressBlock: jest.fn() }));
jest.mock("../../instanceSettingsService", () => ({ getInstanceSettings: jest.fn() }));
jest.mock("../../internetGate", () => ({ throughInternet: jest.fn() }));
jest.mock("../../../utils/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn() },
}));

import { instanceTuning } from "../../instanceTuning";
import { egressBlock } from "../../externalServices/egress";
import { clearOverpassCooldowns, DEFAULT_OVERPASS_URL, overpassEndpoint } from "../overpass";
import { fetchOpenData } from "../http";
import { SERVICES } from "../../externalServices/catalogue";
import logger from "../../../utils/logger";
import { fetchMarketTile } from "../../dawarich/marketVisits/catalog";

const PRIMARY = DEFAULT_OVERPASS_URL;
const FALLBACK = "https://overpass.kumi.systems/api/interpreter";
const originalFetch = global.fetch;
const fetchMock = jest.fn();
const ask = () =>
  fetchOpenData("overpass", overpassEndpoint(), {
    form: { data: "[out:json];node(1);out;" },
    timeoutMs: 20000,
  });
const ok = () => new Response('{"elements":[]}', { status: 200 });

beforeEach(() => {
  jest.clearAllMocks();
  clearOverpassCooldowns();
  jest
    .mocked(instanceTuning)
    .mockReturnValue({ marketOverpassUrl: null, overpassFallbackUrls: null } as ReturnType<
      typeof instanceTuning
    >);
  jest.mocked(egressBlock).mockResolvedValue(null);
  fetchMock.mockReset();
  global.fetch = fetchMock;
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

it.each([429, 500, 502, 504])(
  "fails over after HTTP %s, preserving query and per-attempt timeout",
  async (status) => {
    const timeout = jest.spyOn(AbortSignal, "timeout");
    fetchMock.mockResolvedValueOnce(new Response("busy", { status })).mockResolvedValueOnce(ok());
    expect(await ask()).toEqual({ ok: true, body: { elements: [] } });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([PRIMARY, FALLBACK]);
    expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body);
    expect(timeout.mock.calls).toEqual([[20000], [20000]]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "overpass_failover", from: PRIMARY, endpoint: FALLBACK })
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "overpass_answer", endpoint: FALLBACK, status: 200 })
    );
  }
);
it.each([400, 401, 403, 404])("does not fail over or cool down on HTTP %s", async (status) => {
  fetchMock
    .mockResolvedValueOnce(new Response("bad query", { status }))
    .mockResolvedValueOnce(ok());
  expect(await ask()).toEqual({ ok: false, failure: "unavailable", status });
  await ask();
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([PRIMARY, PRIMARY]);
});
it.each([new TypeError("ECONNRESET"), new DOMException("timeout", "TimeoutError")])(
  "fails over on transport error %s",
  async (error) => {
    fetchMock.mockRejectedValueOnce(error).mockResolvedValueOnce(ok());
    expect((await ask()).ok).toBe(true);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([PRIMARY, FALLBACK]);
  }
);
it("skips a cooling endpoint, then retries it after five minutes", async () => {
  const now = jest.spyOn(Date, "now").mockReturnValue(1000);
  fetchMock
    .mockResolvedValueOnce(new Response("busy", { status: 502 }))
    .mockImplementation(async () => ok());
  await ask();
  await ask();
  now.mockReturnValue(301001);
  await ask();
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([PRIMARY, FALLBACK, FALLBACK, PRIMARY]);
});
it("uses only primary when the fallback switch is off", async () => {
  jest
    .mocked(egressBlock)
    .mockImplementation(async (id) => (id === "overpassFallback" ? "service_off" : null));
  fetchMock.mockResolvedValueOnce(new Response("busy", { status: 502 }));
  expect(await ask()).toEqual({ ok: false, failure: "unavailable", status: 502 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe(PRIMARY);
});
it("sends nothing with the internet master switch off", async () => {
  jest.mocked(egressBlock).mockResolvedValue("internet_off");
  expect((await ask()).ok).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});
it("uses the admin endpoint list in order", async () => {
  jest.mocked(instanceTuning).mockReturnValue({
    marketOverpassUrl: "https://primary.example/api",
    overpassFallbackUrls: " https://one.example/api, https://two.example/api ",
  } as ReturnType<typeof instanceTuning>);
  fetchMock
    .mockRejectedValueOnce(new TypeError("reset"))
    .mockResolvedValueOnce(new Response("busy", { status: 503 }))
    .mockResolvedValueOnce(ok());
  expect((await ask()).ok).toBe(true);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "https://primary.example/api",
    "https://one.example/api",
    "https://two.example/api",
  ]);
});
it("does not retry malformed JSON", async () => {
  fetchMock.mockResolvedValueOnce(new Response("not json"));
  expect((await ask()).ok).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
it("retries a timeout while reading the body", async () => {
  fetchMock
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new DOMException("timeout", "TimeoutError");
      },
    })
    .mockResolvedValueOnce(ok());
  expect((await ask()).ok).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
it("registers an independent default-on public-data policy switch and admin setting", () => {
  expect(SERVICES.find((s) => s.id === "overpassFallback")).toMatchObject({
    category: "openData",
    level: "instance",
    credential: "none",
    keyless: true,
    alwaysOn: false,
    enabled: { kind: "policy" },
    fields: [expect.objectContaining({ column: "overpassFallbackUrls" })],
  });
});

it("routes the streaming market client through the same failover chain", async () => {
  const tile = { key: "test", south: 52.5, north: 52.55, west: 13.4, east: 13.45 };
  fetchMock
    .mockResolvedValueOnce(new Response("busy", { status: 502 }))
    .mockResolvedValueOnce(ok());
  await fetchMarketTile(tile, PRIMARY, fetchMock);
  expect(fetchMock.mock.calls.map(([url]) => url.origin)).toEqual([
    "https://overpass-api.de",
    "https://overpass.kumi.systems",
  ]);
  expect(fetchMock.mock.calls[0][0].searchParams.get("data")).toBe(
    fetchMock.mock.calls[1][0].searchParams.get("data")
  );
});
