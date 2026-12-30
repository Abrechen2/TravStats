import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) =>
      o && "row" in o ? `${k}|${String(o.sheet)}|${String(o.row)}` : k,
    i18n: { language: "de", getFixedT: () => (k: string) => k },
  }),
}));
vi.mock("../../../hooks/useEnabledDomains", () => ({
  useEnabledDomains: () => ({ isEnabled: () => true }),
}));
vi.mock("../../../lib/xlsx/importClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/xlsx/importClient")>();
  const sheet = (key: string) => ({
    key,
    created: 0,
    updated: 0,
    skipped: 0,
    errors: 1,
    deleted: 0,
    rows: [{ row: 5, action: "error", id: null, label: "#5", message: "tour_needs_name" }],
  });
  return {
    ...actual,
    readWorkbookForImport: vi.fn().mockResolvedValue([{ key: "tours", rows: [{}] }]),
    sendImport: vi.fn().mockResolvedValue({
      dryRun: true,
      mode: "merge",
      clean: false,
      backupId: null,
      sheets: [sheet("tours"), sheet("tourPoints")],
    }),
  };
});

import SpreadsheetSection from "../SpreadsheetSection";

describe("SpreadsheetSection — error list", () => {
  it("names the sheet of a failed row, since row numbers repeat across sheets (forgejo#460)", async () => {
    render(<SpreadsheetSection />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "export.xlsx")] } });

    expect(await screen.findByText("xlsx:import.sheetRowError|xlsx:sheets.tours|5")).toBeTruthy();
    expect(screen.getByText("xlsx:import.sheetRowError|xlsx:sheets.tourPoints|5")).toBeTruthy();
  });
});
