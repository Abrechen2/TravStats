import { describe, expect, it, vi } from "vitest";
import { bahnBookmarkletHref, bahnBookmarkletSource } from "../bahnBookmarklet";
import { decodeBahnHandoff } from "../bahnHandoff";

const ORIGIN = "https://travstats.example";
const VBID = "0f0e0d0c-0b0a-4908-8706-050403020100";
const RECON =
  "¶HKI¶T$A=1@O=Augsburg Hbf@L=8000013@a=128@$A=1@O=München Hbf@L=8000261@a=128@" +
  "$202611030808$202611030854$RB 57099$$1$$$$$$¶KC¶";

interface Run {
  /** Where the bookmarklet sent the browser; null when it stayed. */
  target: string | null;
  fetch: ReturnType<typeof vi.fn>;
}

/**
 * Runs the bookmarklet as the browser would — decoded from its `javascript:`
 * address — against a stand-in bahn.de page: its address, its fetch, its prompt.
 */
async function runOn(
  pageUrl: string,
  answer: () => Promise<Response>,
  promptAnswer: string | null = null,
  promptText = "Link?"
): Promise<Run> {
  const href = bahnBookmarkletHref(ORIGIN, promptText);
  expect(href.startsWith("javascript:")).toBe(true);
  const code = decodeURIComponent(href.slice("javascript:".length));
  const page = new URL(pageUrl);
  const location = { hostname: page.hostname, href: pageUrl };
  const fetch = vi.fn(answer);
  const prompt = vi.fn(() => promptAnswer);
  new Function("location", "fetch", "prompt", code)(location, fetch, prompt);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  return { target: location.href === pageUrl ? null : location.href, fetch };
}

const json = (body: unknown, status = 200): Promise<Response> =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

/** First request answers the connection, the second the recon POST. */
async function runOnSequence(answer: unknown, recon: unknown, reconStatus = 200): Promise<Run> {
  let call = 0;
  return runOn(`https://www.bahn.de/buchung/start?vbid=${VBID}`, () =>
    ++call === 1 ? json(answer) : json(recon ?? {}, reconStatus)
  );
}

const fragmentOf = (target: string | null): string => {
  expect(target?.startsWith(`${ORIGIN}/rail/from-bahn#`)).toBe(true);
  return target!.slice(target!.indexOf("#"));
};

describe("the „In TravStats übernehmen“ bookmarklet (forgejo#204)", () => {
  it("carries a section's line (mittelText) over, so a regional train is not just a number", async () => {
    const run = await runOn(`https://www.bahn.de/buchung/start?vbid=${VBID}`, () =>
      json({
        verbindungsAbschnitte: [
          {
            abfahrtsOrt: "Augsburg Hbf",
            ankunftsOrt: "München Hbf",
            verkehrsmittel: { name: "54876", kurzText: "RE", mittelText: "RE 9" },
          },
        ],
      })
    );
    const decoded = decodeBahnHandoff(fragmentOf(run.target));
    expect(JSON.stringify(decoded)).toContain('"mittelText":"RE 9"');
  });

  it("reads the sections from the page's recon POST when the connection answer has none (forgejo#448)", async () => {
    const answer = {
      startOrt: "Marktoberdorf Nord",
      hinfahrtDatum: "2026-12-24T22:10:00+01:00",
      hinfahrtRecon: "¶HKI¶T$...62797$$1¶",
    };
    const recon = {
      verbindungen: [
        {
          verbindungsAbschnitte: [
            {
              abfahrtsOrt: "Marktoberdorf Nord",
              ankunftsOrt: "Kaufbeuren",
              verkehrsmittel: { name: "62797", kurzText: "BRB", mittelText: "RB77" },
            },
          ],
        },
      ],
    };
    const run = await runOn(`https://www.bahn.de/buchung/start?vbid=${VBID}`, () => json(answer));
    // The stand-in answers every request alike, so a second call proves the POST is made...
    expect(run.fetch).toHaveBeenCalledTimes(2);
    expect(run.fetch.mock.calls[1][0]).toBe("/web/api/angebote/recon");
    const sent = JSON.parse(run.fetch.mock.calls[1][1].body as string) as {
      ctxRecon: string;
      anfrageZeitpunkt: string;
    };
    expect(sent).toMatchObject({
      ctxRecon: answer.hinfahrtRecon,
      anfrageZeitpunkt: "2026-12-24T22:10:00",
    });
    // A provider can return an empty array instead of omitting the sections.
    const empty = await runOnSequence({ ...answer, verbindungsAbschnitte: [] }, recon);
    expect(empty.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(decodeBahnHandoff(fragmentOf(empty.target)))).toContain(
      '"mittelText":"RB77"'
    );

    // ...and what it answers is what is handed over.
    const withSections = await runOnSequence(answer, recon);
    expect(JSON.stringify(decodeBahnHandoff(fragmentOf(withSections.target)))).toContain(
      '"mittelText":"RB77"'
    );
  });

  it("goes on without sections when the recon POST is refused — the click never fails because of it", async () => {
    const answer = { hinfahrtDatum: "2026-12-24T22:10:00+01:00", hinfahrtRecon: "¶HKI¶T$x¶" };
    const run = await runOnSequence(answer, null, 403);
    expect(fragmentOf(run.target)).toMatch(/^#d=/);
    expect(JSON.stringify(decodeBahnHandoff(fragmentOf(run.target)))).toContain("hinfahrtRecon");
  });

  it("fetches the connection same-origin on bahn.de and hands it over in the fragment", async () => {
    const run = await runOn(
      `https://www.bahn.de/buchung/start?vbid=${VBID.replace(/-/g, "%2D")}`,
      () => json({ hinfahrtRecon: RECON, klasse: "KLASSE_2", reisende: [{ alter: 30 }] })
    );
    expect(run.fetch).toHaveBeenCalledTimes(
      2
    ); /* the connection, then the recon POST: this answer has no sections */
    expect(run.fetch.mock.calls[0][0]).toBe(`/web/api/angebote/verbindung/${VBID}`);
    expect(decodeBahnHandoff(fragmentOf(run.target))).toEqual({
      kind: "answer",
      answer: { hinfahrtRecon: RECON, klasse: "KLASSE_2" },
    });
  });

  it("trims web-client sections to the fields a connection needs", async () => {
    const run = await runOn(`https://www.bahn.de/buchung/start?vbid=${VBID}`, () =>
      json({
        verbindung: {
          verbindungsAbschnitte: [
            {
              abfahrtsOrt: "Augsburg Hbf",
              ankunftsOrt: "München Hbf",
              abfahrtsZeitpunkt: "2026-11-03T08:08:00",
              ankunftsZeitpunkt: "2026-11-03T08:54:00",
              halte: [{ name: "Mering" }],
              abfahrtsOrtExtId: "8000013",
              ankunftsOrtExtId: "8000261",
              verkehrsmittel: {
                name: "RB 57099",
                typ: "REGIONALZUEGE",
                produktGattung: "REGIONAL",
                zugattribute: [{}],
              },
            },
          ],
        },
      })
    );
    const decoded = decodeBahnHandoff(fragmentOf(run.target));
    expect(decoded).toEqual({
      kind: "answer",
      answer: {
        verbindungsAbschnitte: [
          {
            abfahrtsOrt: "Augsburg Hbf",
            ankunftsOrt: "München Hbf",
            abfahrtsZeitpunkt: "2026-11-03T08:08:00",
            ankunftsZeitpunkt: "2026-11-03T08:54:00",
            // The stops' EVA numbers and the product group travel along: they tell a tram from a train.
            abfahrtsOrtExtId: "8000013",
            ankunftsOrtExtId: "8000261",
            verkehrsmittel: { name: "RB 57099", typ: "REGIONALZUEGE", produktGattung: "REGIONAL" },
          },
        ],
      },
    });
  });

  it("asks for the link on a bahn.de page without one, and stops when the user cancels", async () => {
    const asked = await runOn(
      "https://www.bahn.de/",
      () => json({ hinfahrtRecon: RECON }),
      `https://www.bahn.de/buchung/start?vbid=${VBID}`
    );
    expect(asked.fetch).toHaveBeenCalledTimes(2); /* the connection, then the recon POST */
    expect(fragmentOf(asked.target)).toMatch(/^#d=/);

    const cancelled = await runOn("https://www.bahn.de/", () => json({}), null);
    expect(cancelled.fetch).not.toHaveBeenCalled();
    expect(cancelled.target).toBeNull();
  });

  it("reports every failure as a code, never fetching off bahn.de", async () => {
    const elsewhere = await runOn(`https://evil.example/?vbid=${VBID}`, () => json({}));
    expect(elsewhere.fetch).not.toHaveBeenCalled();
    expect(fragmentOf(elsewhere.target)).toBe("#e=notBahn");

    const noVbid = await runOn("https://www.bahn.de/", () => json({}), "not a link");
    expect(fragmentOf(noVbid.target)).toBe("#e=noVbid");

    const cases: Array<[() => Promise<Response>, string]> = [
      [() => json({ status: "ERROR", code: "OPS_BLOCKED" }, 403), "#e=blocked"],
      [() => json({}, 404), "#e=expired"],
      [() => json({}, 429), "#e=rateLimited"],
      [() => json({}, 500), "#e=providerError"],
      [() => Promise.resolve(new Response("<html>", { status: 200 })), "#e=unreadable"],
      [() => Promise.reject(new TypeError("Failed to fetch")), "#e=fetchFailed"],
    ];
    for (const [answer, expected] of cases) {
      const run = await runOn(`https://www.bahn.de/buchung/start?vbid=${VBID}`, answer);
      expect(fragmentOf(run.target)).toBe(expected);
    }
  });

  it("refuses to hand over more than TravStats accepts", async () => {
    const run = await runOn(`https://www.bahn.de/buchung/start?vbid=${VBID}`, () =>
      json({ hinfahrtRecon: "¶HKI¶" + "x".repeat(60_000) })
    );
    expect(fragmentOf(run.target)).toBe("#e=tooLarge");
  });

  it("refuses a connection with more sections than TravStats reads, instead of cutting it", async () => {
    const section = {
      abfahrtsOrt: "A",
      ankunftsOrt: "B",
      abfahrtsZeitpunkt: "2026-11-03T08:08:00",
      verkehrsmittel: { name: "RB 1" },
    };
    const run = await runOn(`https://www.bahn.de/buchung/start?vbid=${VBID}`, () =>
      json({ verbindung: { verbindungsAbschnitte: Array.from({ length: 31 }, () => section) } })
    );
    expect(fragmentOf(run.target)).toBe("#e=tooLarge");
  });

  it("keeps the origin and a translation inside their strings", () => {
    const source = bahnBookmarkletSource('https://a"b', 'Füg ein: "$&" $1 %20 #x');
    expect(source).toContain(JSON.stringify('https://a"b/rail/from-bahn'));
    expect(source).toContain(JSON.stringify('Füg ein: "$&" $1 %20 #x'));
    expect(() => new Function(source)).not.toThrow();
  });
});
