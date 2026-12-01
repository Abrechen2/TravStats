import { useEffect } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import StatsPurposeControl from "../StatsPurposeControl";
import StatsPurposeBoundary from "../StatsPurposeBoundary";
import { api } from "../../../lib/api/client";
import { statsPurposeFor } from "../../../lib/stats/statsPurpose";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
afterEach(cleanup);

it("persists the group, preserves URL params, refetches all children and sends purpose", async () => {
  const requests: unknown[] = [];
  function Content() {
    const location = useLocation();
    useEffect(() => {
      void api.get("/stats/summary", {
        adapter: async (config) => {
          requests.push(config.params);
          return { data: {}, status: 200, statusText: "OK", headers: {}, config };
        },
      });
    }, []);
    return (
      <>
        <StatsPurposeControl />
        <output>{location.search}</output>
      </>
    );
  }
  const view = render(
    <MemoryRouter initialEntries={["/stats?tab=flight&purpose=private"]}>
      <StatsPurposeBoundary>
        <Content />
      </StatsPurposeBoundary>
    </MemoryRouter>
  );
  await waitFor(() => expect(requests).toEqual([{ purpose: "private" }]));
  expect(screen.getByRole("button", { name: "stats:purpose.private" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  fireEvent.click(screen.getByRole("button", { name: "stats:purpose.business" }));
  await waitFor(() => expect(requests).toEqual([{ purpose: "private" }, { purpose: "business" }]));
  expect(screen.getByRole("status")).toHaveTextContent("tab=flight&purpose=business");
  fireEvent.click(screen.getByRole("button", { name: "stats:purpose.all" }));
  await waitFor(() => expect(requests).toHaveLength(3));
  expect(requests[2]).toBeUndefined();
  view.unmount();
  expect(statsPurposeFor("get", "/stats/summary")).toBeUndefined();
});

describe("API purpose scope", () => {
  it("does not filter writes or unrelated requests", () => {
    render(
      <MemoryRouter initialEntries={["/stats?purpose=business"]}>
        <StatsPurposeBoundary>
          <div />
        </StatsPurposeBoundary>
      </MemoryRouter>
    );
    for (const path of [
      "/evidence/flightAirline/LH",
      "/stats/page",
      "/stats/years",
      "/rail/stats",
      "/flights",
      "/achievements",
    ])
      expect(statsPurposeFor("get", path)).toBe("business");
    expect(statsPurposeFor("post", "/flights")).toBeUndefined();
    expect(statsPurposeFor("get", "/settings")).toBeUndefined();
  });
});
