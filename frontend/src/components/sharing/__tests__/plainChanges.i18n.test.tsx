import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";

import i18n, { loadLanguage } from "../../../i18n/config";
import ShareNoticeCard from "../../inbox/ShareNoticeCard";
import { pendingRows, hasOpenRows, applySentence } from "../../inbox/pendingChangeCopy";
import type { PendingChange, PendingItem } from "../../../types/sharingPending";
import type { ShareNotice } from "../../../types/sharing";
import { locationDelta, plainChanges, plainFieldLabel, possessive } from "../plainChanges";

/**
 * Against the real translator (owner, 2026-11-29: a conflict said "Haus, Breite, Länge, Hausort"
 * and he could not tell what Übernehmen does): latitude and longitude are ONE "Lage" row with a
 * distance, no raw field name reaches the screen, a difference nobody can see is only counted, and
 * the conflict buttons name both values.
 */
const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);
const num = (value: number) => ({ kind: "number" as const, value });
const text = (value: string) => ({ kind: "text" as const, value });

beforeAll(async () => {
  await loadLanguage("de");
  await i18n.changeLanguage("de");
});

vi.mock("../../../hooks/useTranslation", async () => {
  const { default: real } = await import("../../../i18n/config");
  return {
    useTranslation: () => ({
      t: (k: string, o?: Record<string, unknown>) => real.t(k, o),
      i18n: real,
    }),
  };
});

describe("plainChanges", () => {
  it("hides a shift under 100 m and keeps the other differences of the stay", () => {
    const { rows, hidden } = plainChanges(
      [
        { key: "lat", field: "lodging.lat", here: num(38.9), there: num(38.90005) },
        { key: "lon", field: "lodging.lon", here: num(-77.04), there: num(-77.04) },
        {
          key: "city",
          field: "lodging.city",
          here: text("Washington"),
          there: text("Washington, D.C."),
        },
      ],
      "de",
      t
    );
    expect(hidden.map((h) => h.key)).toEqual(["lat", "lon"]);
    expect(rows.map((r) => r.label)).toEqual(["Hotel: Ort"]);
  });

  it("a shift over 100 m is one Lage row that names metres and compass direction", () => {
    const { rows } = plainChanges(
      [
        { key: "lat", field: "lodging.lat", here: num(38.9), there: num(38.902) },
        { key: "lon", field: "lodging.lon", here: num(-77.04), there: num(-77.04) },
      ],
      "de",
      t
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe("Hotel: Lage");
    expect(rows[0].keys).toEqual(["lat", "lon"]);
    expect(rows[0].location?.meters).toBeCloseTo(222, -1);
    expect(rows[0].location?.compass).toBe(0);
  });

  it("hides what makes no visible difference and keeps a real one", () => {
    const { rows, hidden } = plainChanges(
      [
        { key: "a", field: "gate", here: { kind: "empty" }, there: { kind: "empty" } },
        { key: "b", field: "terminal", here: num(1.00001), there: num(1.000012) },
        { key: "c", field: "gate", here: text("A1"), there: text("B2") },
      ],
      "de",
      t
    );
    expect(hidden.map((h) => h.key)).toEqual(["a", "b"]);
    expect(rows.map((r) => r.keys)).toEqual([["c"]]);
  });

  it("gives a direction by compass sector", () => {
    expect(locationDelta({ lat: 0, lon: 0 }, { lat: 0, lon: 0.001 }).compass).toBe(2);
    expect(locationDelta({ lat: 0, lon: 0 }, { lat: -0.001, lon: 0 }).compass).toBe(4);
  });

  it("possessive of a name", () => {
    expect(possessive("Herbert", "de")).toBe("Herberts");
    expect(possessive("Hans", "de")).toBe("Hans'");
    expect(possessive("Ben", "en")).toBe("Ben's");
  });
});

describe("no raw field key is rendered", () => {
  const dir = path.resolve(__dirname, "../../../i18n/resources/de/sharing.json");
  const fields = JSON.parse(fs.readFileSync(dir, "utf8")).fields as Record<string, unknown>;
  const keys = Object.entries(fields).flatMap(([k, v]) =>
    typeof v === "object" && v !== null ? Object.keys(v).map((s) => `${k}.${s}`) : [k]
  );

  it("every labelled fact shows its label, never its key", () => {
    for (const key of keys) expect(plainFieldLabel(key, t), key).not.toBe(key);
  });

  it("an unlisted fact reads 'Angabe', not its key", () => {
    expect(plainFieldLabel("someNewFact", t)).toBe("Angabe");
    expect(plainFieldLabel("lodging.mystery", t)).toBe("Angabe");
  });

  it("the old 'Haus: …' labels are gone", () => {
    for (const key of keys.filter((k) => k.startsWith("lodging."))) {
      expect(plainFieldLabel(key, t)).toMatch(/^Hotel: /);
    }
  });
});

const change = (over: Partial<PendingChange>): PendingChange => ({
  id: "c",
  kind: "update",
  entityType: "lodgingStay",
  entryId: "s1",
  label: "Washington Plaza",
  field: "x",
  here: text("a"),
  there: text("b"),
  exact: null,
  downgrade: false,
  conflict: false,
  reason: null,
  ...over,
});
const item = (changes: PendingChange[], over: Partial<PendingItem> = {}): PendingItem => ({
  id: "i",
  tripId: "t",
  tripName: "USA",
  actor: { id: "u", username: "n", displayName: "Herbert" },
  remoteActor: null,
  createdAt: "2026-11-29T10:00:00.000Z",
  updatedAt: "2026-11-29T10:00:00.000Z",
  decidedAt: null,
  applied: 0,
  rejected: 0,
  changes,
  ...over,
});

describe("pending rows", () => {
  it("lat and lon of one entry are one row that sends both ids", () => {
    const { rows } = pendingRows(
      item([
        change({ id: "la", field: "lodging.lat", here: num(38.9), there: num(38.902) }),
        change({ id: "lo", field: "lodging.lon", here: num(-77.04), there: num(-77.04) }),
      ]),
      "de",
      t
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].ids).toEqual(["la", "lo"]);
    expect(applySentence(rows[0], "de", t)).toMatch(/^Übernehmen: .*liegt \d+ m nördlich/);
  });

  it("an item whose changes are all invisible is not open, and one with none is not either", () => {
    const same = item([change({ id: "g", here: { kind: "empty" }, there: { kind: "empty" } })]);
    expect(hasOpenRows(same, "de", t)).toBe(false);
    expect(hasOpenRows(item([]), "de", t)).toBe(false);
    expect(hasOpenRows(item([change({})]), "de", t)).toBe(true);
  });

  it("the sentence says what Übernehmen changes", () => {
    const { rows } = pendingRows(
      item([
        change({
          id: "c1",
          field: "lodging.city",
          here: text("Washington"),
          there: text("Washington, D.C."),
        }),
      ]),
      "de",
      t
    );
    expect(applySentence(rows[0], "de", t)).toBe(
      "Übernehmen: Bei dir steht danach „Washington, D.C.“ statt „Washington“."
    );
  });
});

describe("conflict notice", () => {
  const notice = {
    id: "n1",
    kind: "conflict",
    entityType: "lodgingStay",
    entityKey: "s1",
    createdAt: "2026-11-29T10:00:00.000Z",
    readAt: null,
    undoneAt: null,
    actor: { id: "u", username: "n", displayName: "Herbert" },
    remoteActor: null,
    after: { label: "Washington Plaza", tripId: "t" },
    changes: [
      { field: "lodging.city", before: text("Washington"), after: text("Washington, D.C.") },
    ],
  } as unknown as ShareNotice;

  it("the buttons name both values and no raw key shows", async () => {
    const onResolve = vi.fn();
    render(
      <MemoryRouter>
        <ShareNoticeCard
          notice={notice}
          busy={false}
          error={null}
          onRead={vi.fn()}
          onUndo={vi.fn()}
          onResolve={onResolve}
          onDeleteCopy={vi.fn()}
          onDuplicate={vi.fn()}
        />
      </MemoryRouter>
    );
    await userEvent.click(screen.getByRole("button", { name: "Meine behalten (Washington)" }));
    expect(onResolve).toHaveBeenCalledWith("mine");
    await userEvent.click(
      screen.getByRole("button", { name: "Herberts übernehmen (Washington, D.C.)" })
    );
    expect(onResolve).toHaveBeenCalledWith("theirs");
    const row = screen.getByTestId("share-conflict");
    expect(within(row).getByText(/Hotel: Ort/)).toBeTruthy();
    expect(screen.queryByText(/lodging\./)).toBeNull();
  });
});
