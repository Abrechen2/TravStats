import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";

import MailExcludedList from "../MailExcludedList";
import MailSenderRules from "../MailSenderRules";
import { mailIntakeApi, type MailExcludedItem } from "../../../lib/api/mailIntake";
import { waitForJob } from "../../../lib/api/jobs";

vi.mock("../../../lib/api/mailIntake", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api/mailIntake")>();
  return {
    ...actual,
    mailIntakeApi: {
      excluded: vi.fn(),
      importExcluded: vi.fn(),
      acceptAttach: vi.fn(),
      blockSender: vi.fn(),
      rules: vi.fn(),
      addRule: vi.fn(),
      removeRule: vi.fn(),
    },
  };
});
vi.mock("../../../lib/api/jobs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api/jobs")>();
  return { ...actual, waitForJob: vi.fn() };
});

const newsletter: MailExcludedItem = {
  id: "c1",
  kind: "candidate",
  receivedAt: "2026-11-02T09:00:00Z",
  from: "keine-antwort@berge-meer.de",
  subject: "Herbst-Newsletter",
  mailClass: "marketing",
  reason: "newsletter",
  documentId: null,
  attachTo: null,
};

describe("MailExcludedList — mails kept out of the proposals", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists each mail with its class and reason", async () => {
    vi.mocked(mailIntakeApi.excluded).mockResolvedValue([newsletter]);
    render(<MailExcludedList disabled={false} />);
    const row = await screen.findByTestId("mail-excluded-item");
    expect(row.textContent).toContain("Herbst-Newsletter");
    expect(row.textContent).toContain("mailIntake:classes.marketing");
    expect(row.textContent).toContain("mailIntake:exclusion.newsletter");
  });

  it("'Doch importieren' downloads it as a job and says so", async () => {
    vi.mocked(mailIntakeApi.excluded).mockResolvedValue([newsletter]);
    vi.mocked(mailIntakeApi.importExcluded).mockResolvedValue({ jobId: "j1", status: null });
    vi.mocked(waitForJob).mockResolvedValue({ imported: 1, proposed: 1, failed: 0 });
    render(<MailExcludedList disabled={false} />);
    fireEvent.click(
      within(await screen.findByTestId("mail-excluded-item")).getByText(
        "mailIntake:excluded.import"
      )
    );
    expect(await screen.findByText("mailIntake:excluded.imported")).toBeTruthy();
    expect(mailIntakeApi.importExcluded).toHaveBeenCalledWith(newsletter);
  });

  it("an attach suggestion is linked only when the user taps 'An Eintrag anhängen'", async () => {
    vi.mocked(mailIntakeApi.excluded).mockResolvedValue([
      {
        ...newsletter,
        id: "m1",
        kind: "message",
        mailClass: "pre_arrival",
        reason: "attach_suggested",
        attachTo: { type: "flight", id: "f1" },
      },
    ]);
    vi.mocked(mailIntakeApi.acceptAttach).mockResolvedValue(undefined);
    render(<MailExcludedList disabled={false} />);
    const row = await screen.findByTestId("mail-excluded-item");
    expect(mailIntakeApi.acceptAttach).not.toHaveBeenCalled();
    fireEvent.click(within(row).getByText("mailIntake:excluded.attach"));
    await waitFor(() => expect(mailIntakeApi.acceptAttach).toHaveBeenCalledWith("m1"));
  });

  it("a failing action is shown, not swallowed", async () => {
    vi.mocked(mailIntakeApi.excluded).mockResolvedValue([newsletter]);
    vi.mocked(mailIntakeApi.blockSender).mockRejectedValue(new Error("boom"));
    render(<MailExcludedList disabled={false} />);
    fireEvent.click(
      within(await screen.findByTestId("mail-excluded-item")).getByText("mailIntake:excluded.block")
    );
    expect((await screen.findByRole("alert")).textContent).toBe("mailIntake:excluded.actionError");
  });
});

describe("MailSenderRules", () => {
  beforeEach(() => vi.clearAllMocks());

  it("adds a rule and shows a learned, subject-scoped one with its scope", async () => {
    vi.mocked(mailIntakeApi.rules).mockResolvedValue([
      {
        id: "r1",
        effect: "deny",
        scope: "address",
        value: "keine-antwort@berge-meer.de",
        subjectStem: "angebote der woche",
        origin: "learned",
        reason: "marketing",
        createdAt: "2026-11-29T10:00:00Z",
      },
    ]);
    vi.mocked(mailIntakeApi.addRule).mockResolvedValue({} as never);
    render(<MailSenderRules disabled={false} />);
    const rule = await screen.findByTestId("mail-rule");
    expect(rule.textContent).toContain("mailIntake:rules.subjectOnly");
    expect(rule.textContent).toContain("mailIntake:rules.learned");
    fireEvent.change(screen.getByLabelText("mailIntake:rules.value"), {
      target: { value: "reise.example" },
    });
    fireEvent.click(screen.getByText("mailIntake:rules.add"));
    await waitFor(() =>
      expect(mailIntakeApi.addRule).toHaveBeenCalledWith("deny", "reise.example")
    );
  });

  it("an invalid value is worded", async () => {
    vi.mocked(mailIntakeApi.rules).mockResolvedValue([]);
    vi.mocked(mailIntakeApi.addRule).mockRejectedValue({
      response: { data: { code: "MAIL_RULE_INVALID" } },
    });
    render(<MailSenderRules disabled={false} />);
    fireEvent.change(await screen.findByLabelText("mailIntake:rules.value"), {
      target: { value: "nonsense" },
    });
    fireEvent.click(screen.getByText("mailIntake:rules.add"));
    expect(await screen.findByText("mailIntake:rules.invalid")).toBeTruthy();
  });
});
