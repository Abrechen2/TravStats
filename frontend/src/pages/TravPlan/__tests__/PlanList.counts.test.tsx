import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { createInstance } from "i18next";
import de from "../../../i18n/resources/de/travplan.json";
import en from "../../../i18n/resources/en/travplan.json";
import { PlanList } from "../PlanList";

const mocks = vi.hoisted(() => ({ list: vi.fn(), t: vi.fn() }));
vi.mock("../../../hooks/useTranslation", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("../../../lib/api/remotePlans", () => ({ remotePlansApi: { list: async () => [] } }));
vi.mock("../../../components/sharing/RemotePlanInvitations", () => ({ default: () => null }));
vi.mock("../../../lib/api/travplan", () => ({
  travplanApi: {
    list: mocks.list,
    capabilities: async () => ({ enabled: true }),
    invitations: async () => [],
  },
}));

describe("independent counts on plan cards", () => {
  it.each(["de", "en"])("uses real %s plurals for zero, one and two", async (lang) => {
    const i18n = createInstance();
    await i18n.init({ lng: lang, resources: { de: { translation: de }, en: { translation: en } } });
    mocks.t.mockImplementation((key: string, opts: Record<string, unknown>) => i18n.t(key, opts));
    mocks.list.mockResolvedValue(
      [0, 1, 2].flatMap((n) => [
        {
          id: "r" + n,
          shape: "route",
          stationsCount: n,
          stagesCount: (n + 1) % 3,
          bookingsCount: 0,
        },
        { id: "s" + n, shape: "stay", ideasCount: n, bookingsCount: (n + 1) % 3 },
      ])
    );
    render(
      <MemoryRouter>
        <PlanList />
      </MemoryRouter>
    );
    const rows =
      lang === "de"
        ? [
            "0 Orte · 1 Fahrt",
            "1 Ort · 2 Fahrten",
            "2 Orte · 0 Fahrten",
            "0 Ideen · 1 Buchung",
            "1 Idee · 2 Buchungen",
            "2 Ideen · 0 Buchungen",
          ]
        : [
            "0 stations · 1 stage",
            "1 station · 2 stages",
            "2 stations · 0 stages",
            "0 ideas · 1 booking",
            "1 idea · 2 bookings",
            "2 ideas · 0 bookings",
          ];
    for (const row of rows) expect(await screen.findByText(row)).toBeInTheDocument();
  });
});
