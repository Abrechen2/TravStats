import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import i18n from "../../../i18n/config";

// The real copy: the interpolation is what is under test.
vi.mock("../../../hooks/useTranslation", async () => {
  const { default: real } = await import("../../../i18n/config");
  return {
    useTranslation: () => ({
      t: (key: string, opts?: Record<string, unknown>) => real.t(key, opts),
      i18n: real,
    }),
  };
});

import ShareNoticeCard from "../ShareNoticeCard";
import type { ShareNotice } from "../../../types/sharing";

const remote = { displayName: "Papa", origin: "https://trav.example.org" };
const notice = (over: Partial<ShareNotice>): ShareNotice => ({
  id: "n1",
  kind: "updated",
  entityType: "lodgingStay",
  entityKey: null,
  after: { label: "Hotel Lisboa", tripId: "t1", entryId: "s1", tripName: "Portugal" },
  createdAt: "2026-11-28T08:00:00.000Z",
  readAt: null,
  undoneAt: null,
  actor: null,
  remoteActor: remote,
  changes: [
    { field: "notes", before: { kind: "text", value: "a" }, after: { kind: "text", value: "b" } },
  ],
  ...over,
});

/** rc.52: a remote actor's name read "{{name}} (https://…)" — the param was never passed. */
describe("ShareNoticeCard names a person on another server", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("de");
  });
  afterAll(async () => {
    await i18n.changeLanguage("de");
  });

  const kinds: Partial<ShareNotice>[] = [
    { kind: "conflict" },
    { kind: "updated" },
    { kind: "deleted", changes: [] },
    {
      kind: "created",
      changes: [],
      after: {
        label: "Hotel Lisboa",
        tripId: "t1",
        entryId: "s1",
        tripName: "Portugal",
        possibleDuplicate: { entryId: "s2", tripId: "t2", tripName: "Lissabon" },
      },
    },
    { kind: "conflict", remoteActor: { ...remote, via: "https://relay.example.org" } },
  ];

  it.each(kinds)("kind $kind shows the display name, never a placeholder", (over) => {
    const { container, unmount } = render(
      <MemoryRouter>
        <ShareNoticeCard
          notice={notice(over)}
          busy={false}
          error={null}
          onRead={vi.fn()}
          onUndo={vi.fn()}
          onDeleteCopy={vi.fn()}
          onResolve={vi.fn()}
          onDuplicate={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(container.textContent).not.toContain("{{");
    expect(screen.getAllByText(/Papa \(https:\/\/trav\.example\.org\)/).length).toBeGreaterThan(0);
    unmount();
  });
});
