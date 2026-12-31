import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";

/**
 * The inbox suggestion switches on `/settings` (forgejo#306): flat columns,
 * nested in the API as `tripSuggestions` and `staySuggestions`. GET reports
 * them with their defaults, PUT writes only the keys it names.
 */
/** The owner's prod settings (spec 2026-12-01): business with evidence, private off. */
const OWNER_PURPOSES = {
  business: { enabled: true, requireEvidence: true },
  private: { enabled: false },
};

describe("settings — inbox suggestion switches", () => {
  let cookie: string[];
  let userId: string;
  const username = `suggestion-switches-${Date.now()}`;

  beforeEach(async () => {
    await prisma.user.deleteMany({ where: { username } });
    // Created directly: registering goes through the instance's user limit, and
    // accounts that earlier suites of the same process left behind made it answer
    // 409 (forgejo#486).
    const user = await prisma.user.create({
      data: { username, passwordHash: await hashPassword("password123") },
    });
    userId = user.id;
    cookie = [`auth_token=${generateToken(user.id)}`];
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username } });
    await prisma.$disconnect();
  });

  it("GET reports the defaults: both on, Immich evidence on, LLM classification off", async () => {
    const res = await request(app).get("/api/v1/settings").set("Cookie", cookie).expect(200);
    expect(res.body.tripSuggestions).toEqual({
      enabled: true,
      quietDays: 14,
      notBefore: null,
      // A new account: both purposes off until the user turns one on (spec 2026-12-01).
      purposes: {
        business: { enabled: false, requireEvidence: false },
        private: { enabled: false },
      },
    });
    expect(res.body.staySuggestions).toEqual({
      enabled: true,
      immichEvidence: true,
      llmPlaceClassification: false,
    });
  });

  it("refuses a purposes object that is not whole", async () => {
    await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ tripSuggestions: { purposes: { business: { enabled: true } } } })
      .expect(400);
  });

  it("refuses a quiet period outside 0–90 days", async () => {
    await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ tripSuggestions: { quietDays: 91 } })
      .expect(400);
  });

  it("takes the 'no suggestions before' day as a date or null, nothing else", async () => {
    for (const bad of ["01.09.2026", "2026-13-40", 5]) {
      await request(app)
        .put("/api/v1/settings")
        .set("Cookie", cookie)
        .send({ tripSuggestions: { notBefore: bad } })
        .expect(400);
    }
    await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ tripSuggestions: { notBefore: "2026-09-01" } })
      .expect(200);
    const cleared = await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ tripSuggestions: { notBefore: null } })
      .expect(200);
    expect(cleared.body.tripSuggestions.notBefore).toBeNull();
  });

  it("PUT persists each switch to its column and echoes it back", async () => {
    const put = await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({
        tripSuggestions: {
          enabled: false,
          quietDays: 30,
          notBefore: "2026-09-01",
          purposes: OWNER_PURPOSES,
        },
        staySuggestions: { enabled: false, immichEvidence: false, llmPlaceClassification: true },
      })
      .expect(200);
    expect(put.body.tripSuggestions).toEqual({
      enabled: false,
      quietDays: 30,
      notBefore: "2026-09-01",
      purposes: OWNER_PURPOSES,
    });
    expect(put.body.staySuggestions).toEqual({
      enabled: false,
      immichEvidence: false,
      llmPlaceClassification: true,
    });
    const row = await prisma.userSettings.findUniqueOrThrow({ where: { userId } });
    expect(row).toMatchObject({
      tripSuggestionsEnabled: false,
      tripSuggestionQuietDays: 30,
      staySuggestionsEnabled: false,
      staySuggestionsImmichEvidence: false,
      staySuggestionsLlmPlaceClassification: true,
      tripSuggestionPurposes: OWNER_PURPOSES,
    });
    // Columns, not the JSON blob: a stale blob key must never shadow them.
    expect(row.data).not.toHaveProperty("tripSuggestions");
    expect(row.data).not.toHaveProperty("staySuggestions");
  });

  it("a PUT naming one switch leaves the others alone", async () => {
    await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ staySuggestions: { enabled: false } })
      .expect(200);
    await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ tripSuggestions: { enabled: false } })
      .expect(200);
    await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ display: { theme: "dark" } })
      .expect(200);
    const row = await prisma.userSettings.findUniqueOrThrow({ where: { userId } });
    expect(row.staySuggestionsEnabled).toBe(false);
    expect(row.tripSuggestionsEnabled).toBe(false);
    expect(row.staySuggestionsImmichEvidence).toBe(true);
  });

  it("rejects an unknown key inside a switch group", async () => {
    await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ staySuggestions: { enabled: false, everything: true } })
      .expect(400);
  });
});
