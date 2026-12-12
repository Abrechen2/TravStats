import { expect, afterAll, afterEach, vi } from "vitest";
import { cleanup, configure } from "@testing-library/react";
import * as matchers from "@testing-library/jest-dom/matchers";

// findBy*/waitFor give up after 1 s by default, while a test itself gets 5 s. Under a
// loaded parallel run (SettingsPage, FlightReviewModal: heavy trees whose lazy
// sections import on first render) the first render alone can exceed 1 s, so a
// correct page failed with "Unable to find" and passed alone. The window now
// matches the test timeout; a missing element still fails, only later.
configure({ asyncUtilTimeout: 4000 });

// Extend Vitest's expect with jest-dom matchers
expect.extend(matchers);

// Global react-i18next mock - t function returns the key
// jsdom has no WebGL, so the live probe behind `WebGLGuard` would replace
// every map a test renders with the "no 3D map" notice. Tests that need the
// real probe call `vi.unmock("../../lib/webgl2")`.
vi.mock("../lib/webgl2", async (importActual) => ({
  ...(await importActual<typeof import("../lib/webgl2")>()),
  probeWebGL2: () => true,
}));

// The forms' chips (forgejo#405) fetch the user's own earlier entries on open. A test that
// renders such a form must neither reach the network nor settle a state update outside
// act(): every call stays pending, so the form shows no chips and no failure. A test about
// the chips themselves mocks this module with its own data.
vi.mock("../lib/api/entrySuggestions", async (importActual) => {
  const actual = await importActual<typeof import("../lib/api/entrySuggestions")>();
  const pending = (): Promise<never> => new Promise(() => {});
  return {
    ...actual,
    entrySuggestionsApi: { ferry: pending, rental: pending, cruise: pending, place: pending },
  };
});

// The one-time feature notices (`useFeatureNotice`) read which notices the account
// acknowledged. Existing tests are about the features themselves, so by default every
// notice counts as acknowledged and no request escapes. A test about the notice mocks this
// module itself (see `hooks/__tests__/useFeatureNotice.test.tsx`).
vi.mock("../lib/api/featureNotices", async (importActual) => {
  const actual = await importActual<typeof import("../lib/api/featureNotices")>();
  const at = "2026-12-05T00:00:00.000Z";
  const all = Object.fromEntries(actual.FEATURE_NOTICE_IDS.map((id) => [id, { at }]));
  return {
    ...actual,
    featureNoticesApi: { list: async () => all, acknowledge: async () => all },
  };
});

// The header chip (`useBackgroundTasks`) and the inbox's zone-completion card read their state
// on mount. By default nothing runs and nothing waits, so no request escapes; a test about
// either mocks its module itself.
vi.mock("../lib/api/backgroundTasks", async (importActual) => {
  const actual = await importActual<typeof import("../lib/api/backgroundTasks")>();
  return { ...actual, fetchBackgroundTasks: async () => [] };
});
vi.mock("../lib/api/zoneCompletion", async (importActual) => {
  const actual = await importActual<typeof import("../lib/api/zoneCompletion")>();
  return { ...actual, zoneCompletionApi: { ...actual.zoneCompletionApi, card: async () => null } };
});

// Every lodging view that labels a rating category asks for the account's categories once
// (an own category is named there). Same treatment as the chips above: the call stays pending,
// so the view shows the built-in defaults, and no request escapes. A test about the categories
// themselves mocks this module with its own data.
vi.mock("../lib/api/lodging", async (importActual) => {
  const actual = await importActual<typeof import("../lib/api/lodging")>();
  return { ...actual, getRatingCategories: () => new Promise<never>(() => {}) };
});
// App mounts the readiness shell (invitation card, admin banner), which reads
// `GET /readiness` once the session is confirmed. Same rule as above: the read stays pending,
// so an App-level route test neither reaches the network nor settles state outside act(), and
// the shell shows nothing. A test about readiness mocks this module with its own data.
vi.mock("../lib/api/readiness", async (importActual) => {
  const actual = await importActual<typeof import("../lib/api/readiness")>();
  return { ...actual, fetchReadiness: () => new Promise<never>(() => {}) };
});
// Every list's totals ask how many entries the purpose setting hides (UAT rc.45). Same rule:
// the call stays pending, so the hint shows nothing and no request escapes. A test about the
// hint mocks this module with its own data. Every purpose chip and picker asks for the account's
// purpose catalogue: also pending, so the built-ins show and nothing escapes.
vi.mock("../lib/api/purpose", async (importActual) => {
  const actual = await importActual<typeof import("../lib/api/purpose")>();
  return {
    ...actual,
    purposeApi: {
      ...actual.purposeApi,
      hidden: () => new Promise<never>(() => {}),
      catalogue: () => new Promise<never>(() => {}),
      usage: () => new Promise<never>(() => {}),
    },
  };
});
// Every year picker captions its years from `GET /stats/years/counts`. Same rule: no request
// escapes, the pickers show plain years. A test about the captions un-mocks this module.
vi.mock("../lib/stats/useYearCounts", async (importActual) => {
  const actual = await importActual<typeof import("../lib/stats/useYearCounts")>();
  return { ...actual, useYearCounts: () => ({ of: () => ({}) }) };
});
// Every place glyph asks for the user's own place categories. Same rule as above: a test that
// draws a place neither reaches the network nor settles a state update outside act(), so the
// list stays pending and the built-in glyphs show. A test about the categories mocks this module.
vi.mock("../lib/api/placeCategories", () => ({
  listPlaceCategories: () => new Promise(() => {}),
  createPlaceCategory: () => new Promise(() => {}),
  deletePlaceCategory: () => new Promise(() => {}),
}));

// Every bus, ferry and cruise tile asks once per operator whether a logo exists (`/operators/mark`).
// Same rule as above: the answer stays pending, so the monogram shows, no request escapes and no
// state settles outside act(). A test about the logo mocks this module with its own answer.
vi.mock("../lib/api/operators", async (importActual) => {
  const actual = await importActual<typeof import("../lib/api/operators")>();
  return { ...actual, getOperatorMark: () => new Promise<never>(() => {}) };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: {
      language: "en",
      changeLanguage: vi.fn().mockResolvedValue(undefined),
      isInitialized: true,
    },
  }),
  Trans: ({ children }: { children: React.ReactNode }) => children,
  initReactI18next: {
    type: "3rdParty",
    init: vi.fn(),
  },
}));

// Global settingsStore mock for useTranslation hook
vi.mock("../store/settingsStore", async () => {
  const actual = await vi.importActual("../store/settingsStore");
  // One date and clock format for the whole suite, so an assertion on a date
  // does not depend on the machine's locale (lib/format.ts).
  const defaultState = {
    display: { language: "en", dateFormat: "DD.MM.YYYY", timeFormat: "24h" },
    units: { currency: "EUR", distanceUnit: "kilometers" },
    baseCurrency: "EUR",
    defaults: {
      flightCategory: "business",
      seatClass: "economy",
    },
    cruise: { showCruiseArcs: true },
  };
  const useSettingsStore = Object.assign(
    vi.fn((selector?: (state: Record<string, unknown>) => unknown) => {
      if (typeof selector === "function") {
        return selector(defaultState);
      }
      return defaultState;
    }),
    { getState: () => defaultState }
  );
  return {
    ...actual,
    useSettingsStore,
  };
});

/**
 * A unit test must not reach the network.
 *
 * forgejo#110: four green test files, and stderr carried two jsdom
 * `AggregateError`s from XMLHttpRequest. The cause was that
 * `FlightCompleteStep.timesFieldsWiring.test.tsx` mocked `../../lib/api` while
 * `TripSelectField` imports `tripsApi` from `../../../lib/api/trips` — a
 * different module, so the mock never applied and `getAll()` fired a real
 * request. Its `.catch` logged a warning and the test stayed green, which means
 * the component was never actually exercised against a known answer: the
 * assertion passed on the EMPTY list a failed request leaves behind.
 *
 * A request that escapes is therefore not noise. It is a test asserting
 * something other than what it claims, so it fails here rather than printing.
 * The fix is always to mock the module the component really imports.
 */
const escapedRequests: string[] = [];

const realXhrOpen = globalThis.XMLHttpRequest?.prototype?.open;
if (realXhrOpen) {
  globalThis.XMLHttpRequest.prototype.open = function open(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    escapedRequests.push(`${method} ${String(url)}`);
    return (realXhrOpen as (...args: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof realXhrOpen;
}

const realFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  escapedRequests.push(`${init?.method ?? "GET"} ${url}`);
  return realFetch
    ? realFetch(input as RequestInfo, init)
    : Promise.reject(new Error("fetch is not available in this environment"));
}) as typeof globalThis.fetch;

/**
 * A unit test must not render outside `act(...)` either.
 *
 * The other half of forgejo#110, which asked for unexpected network AND
 * console errors to fail. An `act(...)` warning says a state update landed
 * after the assertions did — so what the test measured is an intermediate
 * render, not the settled one it claims to check. React reports that through
 * `console.error`, and a printed warning in a passing run is read by nobody.
 *
 * NARROWED TO act ON PURPOSE. Failing on every `console.error` turns 152 tests
 * across 51 files red (measured 2026-09-15), and most of those log deliberately
 * while exercising an error path. That is a different piece of work.
 *
 * Held as a ratchet, the way file size is: the 34 files that warn TODAY are
 * frozen in `consoleActBaseline.json`, and a file that is not on the list
 * fails. Adding to that list is not a way out — it only shrinks.
 *
 * It deliberately does NOT fail on a stale entry, which the other ratchets in
 * this repo do. An act warning is timing-dependent: a baselined file can
 * happen not to warn on one run, and failing it there would be flaky. A flaky
 * guard is worse than a weak one, because it teaches people to rerun until
 * green. A clean baselined file prints a note naming itself instead, and the
 * line is deleted by hand.
 *
 * Measured when this landed: every one of the 34 warned on the run that froze
 * them, so the list started exact rather than padded.
 */
import actBaseline from "./consoleActBaseline.json";

const baselinedFiles = new Set(actBaseline as string[]);

/** The path as the baseline spells it: repo-relative, forward slashes. */
function currentTestFile(): string {
  const raw = expect.getState().testPath ?? "";
  const normalized = raw.replace(/${BS}${BS}/g, "/");
  const marker = "/frontend/";
  const at = normalized.lastIndexOf(marker);
  return at === -1 ? normalized : normalized.slice(at + marker.length);
}

const actWarnings: string[] = [];
let sawActWarningInThisFile = false;

const realConsoleError = console.error.bind(console);
console.error = ((...args: unknown[]) => {
  const text = args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ");
  if (text.includes("not wrapped in act(")) {
    actWarnings.push(text);
    sawActWarningInThisFile = true;
  }
  realConsoleError(...args);
}) as typeof console.error;

afterAll(() => {
  const file = currentTestFile();
  if (baselinedFiles.has(file) && !sawActWarningInThisFile) {
    realConsoleError(
      `[act ratchet] ${file} no longer renders outside act(...). ` +
        "Delete that line from src/__tests__/consoleActBaseline.json — the list only shrinks."
    );
  }
});

/**
 * jsdom has no canvas: `HTMLCanvasElement.prototype.getContext` is a
 * "not implemented" stub that reports through the virtual console and ended
 * every run with "1 unhandled error". `null` is what a browser answers when it
 * cannot give a context, so code under test takes its existing no-canvas path.
 * A test that needs a context spies on `getContext` itself, which replaces this.
 */
if (typeof HTMLCanvasElement !== "undefined") {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    writable: true,
    value: vi.fn(() => null),
  });
}

// Cleanup after each test
afterEach(() => {
  cleanup();

  const seenActWarnings = [...new Set(actWarnings)];
  actWarnings.length = 0;

  if (escapedRequests.length > 0) {
    const seen = [...new Set(escapedRequests)];
    escapedRequests.length = 0;
    throw new Error(
      [
        `This test reached the network ${seen.length === 1 ? "once" : `${seen.length} times`}:`,
        ...seen.map((r) => `  - ${r}`),
        "",
        "A unit test must not. Mock the module the component actually imports —",
        "mocking a barrel such as `lib/api` does NOT cover a component that",
        "imports `lib/api/trips` directly (forgejo#110).",
      ].join("\n")
    );
  }

  if (seenActWarnings.length > 0 && !baselinedFiles.has(currentTestFile())) {
    throw new Error(
      [
        `This test rendered outside act(...) ${seenActWarnings.length === 1 ? "once" : `${seenActWarnings.length} times`}:`,
        ...seenActWarnings.map((e) => `  - ${e.slice(0, 240)}`),
        "",
        "A state update landed after the assertions did, so what was measured",
        "is an intermediate render rather than the settled one. Await the",
        "settled state (findBy*, waitFor) or wrap the interaction in act().",
        "",
        "Do NOT add the file to consoleActBaseline.json — that list only",
        "shrinks (forgejo#110).",
      ].join("\n")
    );
  }
});
