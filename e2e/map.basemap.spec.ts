import { test, expect, type Page } from "@playwright/test";

/**
 * The basemap is actually DRAWN, on the globe and on the flat map.
 *
 * 2.9.1 shipped a globe without an Earth: with maplibre-gl 6.23.1 the page threw
 * an uncaught error and the flight arcs floated over a black disc. Every suite
 * was green, because each one asked whether a canvas exists and none looked at
 * page errors or at what was painted. The uncaught error is what fails on
 * 6.23.1 here; the painted share also catches a basemap that is silently empty.
 *
 * It only fails on the PRODUCTION bundle; on the Vite dev server the broken
 * version passes. CI therefore runs this spec a second time against a build.
 *
 * No tile server is involved: the style and its raster tiles are answered here,
 * in a colour the app never uses, and the test counts that colour.
 * Linux Firefox needs a display for WebGL even in headless mode. On a
 * server, run the suite under xvfb-run so these drawing checks exercise it.
 */
const TILE_RGB = [255, 0, 255] as const;
const TILE_SIZE = 256;

async function solidTile(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ([size, r, g, b]) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, 0, size, size);
      return canvas.toDataURL("image/png");
    },
    [TILE_SIZE, ...TILE_RGB] as const
  );
  return Buffer.from(dataUrl.split(",")[1], "base64");
}

/** Share of the viewport painted in the tile colour, 0 to 1. */
async function tileShare(page: Page): Promise<number> {
  const shot = (await page.screenshot()).toString("base64");
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    let hits = 0;
    // Hue, not the exact value: the globe shades its edge.
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 100 && data[i + 2] > 100 && data[i + 1] < data[i] / 2) hits++;
    }
    return hits / (data.length / 4);
  }, shot);
}

for (const mode of ["globe", "overview"] as const) {
  test(`the basemap is painted and the page does not throw (${mode})`, async ({ page }) => {
    test.setTimeout(60_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.stack || String(error)));

    // Build the fixture on the initial blank page. A signed-in /login
    // starts a redirect and API requests that a second navigation interrupts,
    // reported as uncaught access-control errors by WebKit.
    const tile = await solidTile(page);
    const cors = { "access-control-allow-origin": "*" };
    await page.route(
      (url) => !["localhost", "127.0.0.1"].includes(url.hostname),
      (route) => {
        const url = route.request().url();
        if (/\/styles\//.test(url)) {
          return route.fulfill({
            headers: cors,
            json: {
              version: 8,
              sources: {
                test: {
                  type: "raster",
                  tiles: ["https://tiles.invalid/{z}/{x}/{y}.png"],
                  tileSize: TILE_SIZE,
                },
              },
              layers: [{ id: "test", type: "raster", source: "test" }],
            },
          });
        }
        if (/\.(png|jpe?g|webp)(\?|$)/.test(url)) {
          return route.fulfill({ headers: cors, contentType: "image/png", body: tile });
        }
        return route.abort();
      }
    );

    await page.goto(`/dashboard/all?mode=${mode}`);
    await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({ timeout: 20_000 });
    // The globe covers about a tenth of a desktop viewport, the flat map most of it.
    await expect
      .poll(() => tileShare(page), { timeout: 20_000, intervals: [1_000] })
      .toBeGreaterThan(0.03);
    expect(errors).toEqual([]);
  });
}
