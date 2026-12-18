import { beforeEach, describe, expect, it, vi } from "vitest";

import { mailIntakeApi } from "../../../lib/api/mailIntake";
import { fileHandedMail } from "../fileHandedMail";
import { mailIntakeHandoffOf, type MailIntakeHandoff } from "../mailIntakeHandoff";

vi.mock("../../../lib/api/mailIntake", () => ({ mailIntakeApi: { fileOriginal: vi.fn() } }));

const file = new File(["raw"], "mail.eml", { type: "message/rfc822" });
const valid = {
  messageId: "m1",
  documentId: "d1",
  openedAt: "2026-12-18T10:00:00.000Z",
  domain: "lodging",
  document: { kind: "file", file },
};
const handoff = valid as unknown as MailIntakeHandoff;

describe("mailIntakeHandoffOf", () => {
  it("carries the kept document's id, and refuses a hand-off without it", () => {
    expect(mailIntakeHandoffOf({ mailIntakeHandoff: valid })?.documentId).toBe("d1");
    const { documentId: _id, ...withoutId } = valid;
    expect(mailIntakeHandoffOf({ mailIntakeHandoff: withoutId })).toBeNull();
  });
});

describe("fileHandedMail", () => {
  const report = vi.fn();
  beforeEach(() => {
    report.mockReset();
    vi.mocked(mailIntakeApi.fileOriginal).mockReset();
  });

  it("says so when the server found no entry to file the mail with", async () => {
    vi.mocked(mailIntakeApi.fileOriginal).mockResolvedValue({ entry: null });
    await fileHandedMail(handoff, report);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("says so when the call fails", async () => {
    vi.mocked(mailIntakeApi.fileOriginal).mockRejectedValue(new Error("boom"));
    await fileHandedMail(handoff, report);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("stays silent when the mail was filed", async () => {
    vi.mocked(mailIntakeApi.fileOriginal).mockResolvedValue({
      entry: { type: "lodgingStay", id: "s1" },
    });
    await fileHandedMail(handoff, report);
    expect(report).not.toHaveBeenCalled();
  });
});
