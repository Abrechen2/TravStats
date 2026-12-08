jest.mock("../consent", () => ({ getConsent: jest.fn(), getStatsBaseUrl: jest.fn() }));
jest.mock("../blocker", () => ({ usageStatsBlockedReason: jest.fn(() => null) }));

import { forwardAppPing, forwardAppInstallErasure } from "../appPing";
import { getConsent, getStatsBaseUrl } from "../consent";
import { usageStatsBlockedReason } from "../blocker";

const mockFetch = jest.fn();
global.fetch = mockFetch as unknown as typeof fetch;

beforeEach(() => {
  jest.clearAllMocks();
  (getConsent as jest.Mock).mockResolvedValue("granted");
  (getStatsBaseUrl as jest.Mock).mockReturnValue("https://stats.test");
  (usageStatsBlockedReason as jest.Mock).mockReturnValue(null);
  mockFetch.mockResolvedValue({ ok: true, status: 204 });
});

describe("forwardAppPing", () => {
  it("POSTs the payload to <base>/v1/app-ping under granted consent", async () => {
    await expect(forwardAppPing({ a: 1 })).resolves.toBe(true);
    expect(mockFetch).toHaveBeenCalledWith(
      "https://stats.test/v1/app-ping",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ a: 1 }) })
    );
  });

  it.each(["unset", "denied"])("sends nothing when the instance consent is %s", async (c) => {
    (getConsent as jest.Mock).mockResolvedValue(c);
    await expect(forwardAppPing({})).resolves.toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("sends nothing when the host is blocked or the endpoint is blanked", async () => {
    (usageStatsBlockedReason as jest.Mock).mockReturnValue("test environment");
    await expect(forwardAppPing({})).resolves.toBe(false);
    (usageStatsBlockedReason as jest.Mock).mockReturnValue(null);
    (getStatsBaseUrl as jest.Mock).mockReturnValue("");
    await expect(forwardAppPing({})).resolves.toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("never throws when the receiver is down", async () => {
    mockFetch.mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(forwardAppPing({})).resolves.toBe(false);
  });
});

describe("forwardAppInstallErasure", () => {
  it("DELETEs <base>/v1/app-install/<id> under granted consent", async () => {
    await expect(forwardAppInstallErasure("abc 1")).resolves.toBe(true);
    expect(mockFetch).toHaveBeenCalledWith(
      "https://stats.test/v1/app-install/abc%201",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("sends nothing without consent", async () => {
    (getConsent as jest.Mock).mockResolvedValue("unset");
    await expect(forwardAppInstallErasure("abc")).resolves.toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
