/**
 * E2E — FR24 importer critical path
 *
 * The clean sample must import all eight flights. The original export has
 * three conflicting durations: those should be flagged, remain importable
 * and be recognised as duplicates on a second upload.
 */
import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import path from "path";

const FR24_FIXTURE = path.resolve(__dirname, "fixtures/fr24-sample.csv");
// Derive the clean case from the original CSV without changing any local clock.
// Each stated duration differs by an hour from the airport-local times on
// that date. Keep the unmodified export for the warning and dedup case.
const CLEAN_SAMPLE = {
  name: "fr24-clean.csv",
  mimeType: "text/csv",
  buffer: Buffer.from(
    readFileSync(FR24_FIXTURE, "utf8")
      .replace(",08:55:00,", ",07:55:00,") // LH401 FRA → JFK during the US/EU DST gap
      .replace(",14:55:00,", ",13:55:00,") // QF12 LAX → SYD, arriving two dates later
      .replace(",04:30:00,", ",05:30:00,") // TK1989 IST → LHR in November
  ),
};

// Navigate to Settings → Daten → Import by its address
async function gotoImportSection(page: Page): Promise<void> {
  // Settings are one route per group since 2.7: Import is a section of the
  // "Daten" page, and the sidebar lists pages as links, not a <button> per
  // section — so the old `button:has-text("Import")` waited for nothing.
  await page.goto("/settings/data?section=import");
  // Wait for at least the FR24 tile heading to confirm we're in the right section
  // Both locales. The config runs de-DE, so an English-only matcher never
  // found this tile and the case failed on the UI's language rather than on
  // the importer (AUD-098, "Importtests englische Beschriftungen").
  await expect(page.getByText(/Von Flightradar24|From Flightradar24/)).toBeVisible();
}

/** The eight flight numbers the golden fixture carries. */
const FIXTURE_FLIGHT_NUMBERS = [
  "AA1234",
  "AC456",
  "KL1844",
  "LH401",
  "QF12",
  "SQ938",
  "TK1989",
  "WN2147",
];

/**
 * Remove anything a previous run of this file imported.
 *
 * The fixture is a fixed file, so on a second run its eight rows come back as
 * DUPLICATES rather than as "8 ready" and the happy path fails — the suite
 * only passed on a database that had never seen it (CAMPAIGN.md, CAMP-04).
 * A test that cannot run twice is a test that will be deleted the first time
 * it is inconvenient.
 *
 * Through the API rather than the database, so it goes through the same
 * ownership checks as any other delete and needs no second connection.
 */
async function removeFixtureFlights(page: Page): Promise<void> {
  const res = await page.request.get("/api/v1/flights?limit=500");
  // This authenticated request also verifies the setup project's session.
  // Visiting / twice can abort the navigation to Import in Firefox.
  await expect(res).toBeOK();
  const body = (await res.json()) as { flights?: { id: string; flightNumber: string | null }[] };
  const doomed = (body.flights ?? []).filter(
    (f) => f.flightNumber && FIXTURE_FLIGHT_NUMBERS.includes(f.flightNumber)
  );
  for (const flight of doomed) {
    await page.request.delete(`/api/v1/flights/${flight.id}`);
  }
}

test.describe("FR24 importer (Settings → Import)", () => {
  test.beforeEach(async ({ page }) => {
    await removeFixtureFlights(page);
  });

  test("happy path — upload clean sample, preview, commit", async ({ page }) => {
    await gotoImportSection(page);

    // Upload the golden-master CSV fixture via the file input inside the FR24 tile label
    await page.setInputFiles(
      'label:has-text("FR24-CSV auswählen") input[type="file"], label:has-text("Choose FR24 CSV") input[type="file"]',
      CLEAN_SAMPLE
    );

    // Preview modal must appear (role=dialog with aria-labelledby="preview-modal-title")
    await expect(page.getByRole("dialog")).toBeVisible();
    // Golden fixture has 8 data rows → all should be "ready" (no flagged rows)
    await expect(page.getByText(/8 bereit|8 ready/)).toBeVisible();

    // Commit
    await page.click('button:has-text("8 Zeilen importieren"), button:has-text("Import 8 rows")');

    // WAIT for the commit to report success before leaving the page.
    //
    // The click fires a POST; navigating away while it is in flight aborts it.
    // Firefox and WebKit happened to be slow enough that it landed anyway,
    // Chromium was not — so the same test wrote a flight in two engines and
    // silently wrote nothing in the third, and then failed looking for it.
    await expect(page.getByText(/Import abgeschlossen|Import complete/i)).toBeVisible({
      timeout: 20_000,
    });

    // Older entries may be off the first page of the seeded flight list.
    await page.goto("/flights");
    const search = page.getByPlaceholder(
      /Airline, Flugnummer oder Flughafen|Airline, flight number/i
    );
    await expect(search).toBeVisible({ timeout: 15_000 });
    await search.fill("LH401");
    await expect(page.getByRole("row", { name: /LH401.*FRA.*JFK/ })).toBeVisible({
      timeout: 15_000,
    });
  });

  test("re-upload dedup — same file twice flags duplicates in summary", async ({ page }) => {
    await gotoImportSection(page);

    // First upload + commit
    await page.setInputFiles(
      'label:has-text("FR24-CSV auswählen") input[type="file"], label:has-text("Choose FR24 CSV") input[type="file"]',
      FR24_FIXTURE
    );
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(
      page.getByText(/5 bereit · 0 Duplikate · 3 Probleme|5 ready · 0 duplicates · 3 problems/)
    ).toBeVisible();
    await page.click('button:has-text("8 Zeilen importieren"), button:has-text("Import 8 rows")');

    // WAIT for the commit to report success before leaving the page.
    //
    // The click fires a POST; navigating away while it is in flight aborts it.
    // Firefox and WebKit happened to be slow enough that it landed anyway,
    // Chromium was not — so the same test wrote a flight in two engines and
    // silently wrote nothing in the third, and then failed looking for it.
    await expect(page.getByText(/Import abgeschlossen|Import complete/i)).toBeVisible({
      timeout: 20_000,
    });

    // Second upload — same file
    await gotoImportSection(page);
    await page.setInputFiles(
      'label:has-text("FR24-CSV auswählen") input[type="file"], label:has-text("Choose FR24 CSV") input[type="file"]',
      FR24_FIXTURE
    );
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByText(/8 Duplikate|8 duplicates/i)).toBeVisible();
  });
});
