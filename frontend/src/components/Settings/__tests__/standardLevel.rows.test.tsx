import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// The account archive rows read their status on mount; a unit test must not reach the network.
vi.mock("../ChangeHistoryRetentionRow", () => ({ default: () => null }));
vi.mock("../../../lib/api/accountArchive", () => ({
  accountArchiveApi: { status: async () => ({ empty: false, busy: false, maxBytes: 1_000_000 }) },
}));

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { language: "de", getFixedT: () => (k: string) => k },
  }),
}));

vi.mock("../../../hooks/useHasLlm", () => ({ useHasLlm: () => true }));
vi.mock("../../../lib/api/externalServices", () => ({
  externalServicesApi: { accountOverview: vi.fn().mockResolvedValue({ connections: [] }) },
}));
vi.mock("../../../lib/api/locationProvider", () => ({
  locationProviderApi: { get: vi.fn().mockResolvedValue({ kind: "travtrack" }) },
}));
vi.mock("../../../lib/api/backup", () => ({
  backupApi: {
    getInstanceStatus: vi.fn().mockResolvedValue({ completedAt: null, running: false }),
  },
}));
vi.mock("../../../lib/api/webdavSync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/api/webdavSync")>()),
  webdavSyncApi: { get: vi.fn().mockReturnValue(new Promise(() => undefined)) },
}));

vi.mock("../../../lib/api/pendingUpdates", () => ({
  pendingUpdatesApi: { getAll: vi.fn().mockResolvedValue({ updates: [], count: 0 }) },
}));
vi.mock("../OpenSuggestionsRow", () => ({ default: () => null })); // its own tests
vi.mock("../TripSuggestionPurposeRows", () => ({ default: () => null })); // its own tests
import AutoUpdateSection from "../AutoUpdateSection";
import InboxSuggestionsSection from "../InboxSuggestionsSection";
import BackupSection from "../BackupSection";
import { HiddenRowsContext } from "../frame/useExpertRows";
import { useSettingsLevelStore } from "../../../store/settingsLevelStore";

/**
 * Sections holding standard and expert rows at once (forgejo#321): the
 * standard row stays, the tuning goes, and the section frame is told how many
 * settings it left out so it can say so.
 */
const autoUpdate = {
  enabled: true,
  requireApproval: true,
  expiryHours: 24,
};

function renderReporting(ui: JSX.Element): ReturnType<typeof vi.fn> {
  const report = vi.fn();
  render(
    <MemoryRouter>
      <HiddenRowsContext.Provider value={report}>{ui}</HiddenRowsContext.Provider>
    </MemoryRouter>
  );
  return report;
}

const lastHidden = (report: ReturnType<typeof vi.fn>): number =>
  report.mock.calls.length ? (report.mock.calls[report.mock.calls.length - 1][1] as number) : -1;

describe("standard level inside a section", () => {
  beforeEach(() => useSettingsLevelStore.setState({ level: "standard" }));

  it("keeps the live-update switch with approval, and hides the expiry", async () => {
    const report = renderReporting(
      <AutoUpdateSection
        autoUpdateSettings={autoUpdate}
        loadState="loaded"
        onRetryLoad={vi.fn()}
        onSave={vi.fn().mockResolvedValue(undefined)}
      />
    );
    await act(async () => {});
    expect(
      screen.getByRole("switch", { name: "settings:rows.liveUpdates.name" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "settings:rows.approveUpdates.name" })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("settings:autoUpdate.onlyDuringFlight")).toBeNull();
    expect(screen.queryByLabelText("settings:rows.updateExpiry.name")).toBeNull();
    expect(lastHidden(report)).toBe(1);
  });

  it("counts no hidden tuning while live updates are off — there is none to show", async () => {
    const report = renderReporting(
      <AutoUpdateSection
        autoUpdateSettings={{ ...autoUpdate, enabled: false }}
        loadState="loaded"
        onRetryLoad={vi.fn()}
        onSave={vi.fn().mockResolvedValue(undefined)}
      />
    );
    await act(async () => {});
    expect(lastHidden(report)).toBe(0);
  });

  it("draws the tuning rows at the expert level", async () => {
    useSettingsLevelStore.setState({ level: "expert" });
    const report = renderReporting(
      <AutoUpdateSection
        autoUpdateSettings={autoUpdate}
        loadState="loaded"
        onRetryLoad={vi.fn()}
        onSave={vi.fn().mockResolvedValue(undefined)}
      />
    );
    await act(async () => {});
    expect(screen.getByLabelText("settings:rows.updateExpiry.name")).toBeInTheDocument();
    expect(lastHidden(report)).toBe(0);
  });

  it("keeps the trip suggestion switch — it is a consent decision", async () => {
    const report = renderReporting(<InboxSuggestionsSection />);
    await act(async () => {});
    expect(screen.getByRole("switch", { name: /settingsRows:trips\.rvor\.t/ })).toBeInTheDocument();
    // Nothing in this section is left to the expert level: it reports none.
    expect(lastHidden(report)).toBe(-1);
  });

  it("shows every account the server's last backup and keeps the download rows; only the WebDAV tuning is expert", async () => {
    const report = renderReporting(<BackupSection />);
    expect(await screen.findByText("settingsRows:data.srvbackup.t")).toBeInTheDocument();
    expect(screen.getByText("settingsRows:data.meine.t")).toBeInTheDocument();
    // How often and versions to keep (settings v3; "Jetzt hochladen" went in S6).
    expect(lastHidden(report)).toBe(2);
  });
});
