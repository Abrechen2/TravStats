jest.mock("../../../db", () => ({
  prisma: {
    placeList: { findFirst: jest.fn() },
    place: { findMany: jest.fn() },
    placeVisit: { findMany: jest.fn() },
    userSettings: { findUnique: jest.fn() },
  },
}));
jest.mock("../../home/homePlace", () => ({
  deriveHomePlace: jest.fn(async () => ({ homePlace: null })),
}));
jest.mock("../pluginLists", () => ({
  pluginColumnsOf: () => [],
  PLUGIN_ENTRY_CREATED_BY: "plugin",
}));
import { prisma } from "../../../db";
import { listMembers } from "../listMembers";

const query = { sort: "name" as const, order: "asc" as const, page: 1, pageSize: 1 };
const place = (id: string, externalFields: unknown = null) => ({
  id,
  name: id,
  category: "landmark",
  country: "Deutschland",
  isoCountryCode: "DE",
  city: "Maulbronn",
  lat: 49,
  lon: 9,
  createdBy: null,
  dataSource: null,
  listEntries: [
    { id: `e-${id}`, sortIdx: 0, createdBy: "plugin", createdAt: new Date(), externalFields },
  ],
});

describe("list members presentation metadata (mock only)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.placeList.findFirst as jest.Mock).mockResolvedValue({ id: "list", pluginColumns: [] });
    (prisma.place.findMany as jest.Mock).mockResolvedValue([
      place("Alt", { id: "1234", fields: {} }),
      place("Kloster Maulbronn", {
        id: "4711",
        label: "Kloster Maulbronn",
        fields: { city: "Wrong", country: "Wrong" },
      }),
      place("Manuell"),
    ]);
    (prisma.placeVisit.findMany as jest.Mock).mockResolvedValue([
      { id: "v1", placeId: "Alt", visitedAt: null, purpose: "business", purposeKey: null },
      {
        id: "v2",
        placeId: "Kloster Maulbronn",
        visitedAt: null,
        purpose: "private",
        purposeKey: null,
      },
    ]);
    (prisma.userSettings.findUnique as jest.Mock).mockResolvedValue(null);
  });

  it("keeps metadata across pages and searches, including pages without a reference", async () => {
    const result = await listMembers("user", "list", { ...query, q: "Manuell" });
    expect(result).toMatchObject({
      total: 1,
      hasExternalReference: true,
      purposeCount: 2,
      hasHome: false,
    });
    expect(result?.rows[0].external).toBeNull();
  });

  it("uses the place's town and country, never the plugin fields", async () => {
    const result = await listMembers("user", "list", { ...query, q: "Kloster" });
    expect(result?.rows[0]).toMatchObject({
      city: "Maulbronn",
      country: "Deutschland",
      countryCode: "DE",
      external: { id: "4711" },
      distanceKm: null,
    });
  });

  it("distinguishes detailed purposes of the same kind", async () => {
    (prisma.placeVisit.findMany as jest.Mock).mockResolvedValue([
      { purpose: "business", purposeKey: "builtin:work", visitedAt: null },
      { purpose: "business", purposeKey: "builtin:conference", visitedAt: null },
    ]);
    expect((await listMembers("user", "list", query))?.purposeCount).toBe(2);
  });

  it("does not read places for someone else's list", async () => {
    (prisma.placeList.findFirst as jest.Mock).mockResolvedValue(null);
    expect(await listMembers("user", "other", query)).toBeNull();
    expect(prisma.place.findMany).not.toHaveBeenCalled();
  });
});
