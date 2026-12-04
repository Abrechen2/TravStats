import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  FOREIGN_REASON_CODES,
  SOURCE_CARD_IDS,
  SOURCE_COLUMNS,
  SOURCE_FIX,
  SOURCE_REASON_CODES,
  type SourceCardState,
} from "../sourcesBoard";
import { resolveAddress } from "../../pages/Settings/area/redirects";
import de from "../../i18n/resources/de/sources.json";
import en from "../../i18n/resources/en/sources.json";

// The server decides the cards and their reason codes; the web owns the copy. A code
// the server can send without DE/EN copy would render as raw key text.

const has = (tree: unknown, key: string): boolean => {
  const node = key
    .split(".")
    .reduce<unknown>((n, part) => (n as Record<string, unknown> | undefined)?.[part], tree);
  if (typeof node === "string") return true;
  // A counted sentence lives under `_one` / `_other`.
  const parts = key.split(".");
  const parent = parts.slice(0, -1);
  const last = parts[parts.length - 1];
  const holder = parent.reduce<unknown>(
    (n, part) => (n as Record<string, unknown> | undefined)?.[part],
    tree
  ) as Record<string, unknown> | undefined;
  return typeof holder?.[`${last}_other`] === "string";
};

const STATES: SourceCardState[] = ["ready", "idle", "error", "unknown", "info", "demo"];
const ownCodes = SOURCE_REASON_CODES.filter((c) => !FOREIGN_REASON_CODES.includes(c));

describe("sources board", () => {
  it("is byte-identical on both sides", () => {
    const read = (file: string) => fs.readFileSync(file, "utf-8").replace(/\r\n/g, "\n");
    const front = read(path.join(__dirname, "..", "sourcesBoard.ts"));
    const back = read(
      path.join(__dirname, "..", "..", "..", "..", "backend", "src", "shared", "sourcesBoard.ts")
    );
    expect(front).toBe(back);
  });

  it.each(ownCodes)("has DE and EN copy for %s", (code) => {
    expect(has(de, code)).toBe(true);
    expect(has(en, code)).toBe(true);
  });

  it.each([
    ...STATES.map((s) => `state.${s}`),
    ...SOURCE_CARD_IDS.map((id) => `card.${id}.title`),
    ...SOURCE_COLUMNS.map((c) => `column.${c}`),
  ])("has DE and EN copy for %s", (key) => {
    expect(has(de, key)).toBe(true);
    expect(has(en, key)).toBe(true);
  });

  it.each(Object.values(SOURCE_FIX))("lands %s on the page it names", (address) => {
    const url = new URL(address, "http://x");
    if (!url.pathname.startsWith("/settings")) return;
    const { to } = resolveAddress({
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
      isAdmin: true,
      isDomainOn: () => true,
      lastPage: null,
    });
    expect(new URL(to, "http://x").pathname).toBe(url.pathname);
  });
});

describe("wiki links of the board cards", () => {
  it("every card maps to a known wiki page, and an anchor is a lowercase slug", async () => {
    const board = await import("../sourcesBoard");
    expect(Object.keys(board.SOURCE_WIKI).sort()).toEqual([...board.SOURCE_CARD_IDS].sort());
    for (const id of board.SOURCE_CARD_IDS) {
      const { page, anchor } = board.SOURCE_WIKI[id];
      expect(board.WIKI_PAGES).toContain(page);
      if (anchor !== null) expect(anchor).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(board.sourceWikiUrl(id)).toMatch(
        new RegExp(`^https://travstats\\.de/docs/sources-and-automation/${page}/(#.+)?$`)
      );
    }
  });
});
