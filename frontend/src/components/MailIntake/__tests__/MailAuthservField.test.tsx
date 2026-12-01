import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { MailAuthservField } from "../MailAuthservField";
import { mailIntakeApi } from "../../../lib/api/mailIntake";

vi.mock("../../../lib/api/mailIntake", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api/mailIntake")>();
  return { ...actual, mailIntakeApi: { authservSuggestion: vi.fn() } };
});

const suggest = vi.mocked(mailIntakeApi.authservSuggestion);
const SUGGESTION = /folder\.authservSuggest$/;

describe("MailAuthservField", () => {
  beforeEach(() => vi.clearAllMocks());

  it("offers the suggestion and takes it over only on the user's click", async () => {
    suggest.mockResolvedValue({ authservId: "mx.mine.example", mailCount: 12 });
    const onAdopt = vi.fn();
    const onChange = vi.fn();
    render(
      <MailAuthservField
        value=""
        stored={null}
        hasSource
        disabled={false}
        onChange={onChange}
        onAdopt={onAdopt}
      />
    );
    const button = await screen.findByRole("button", { name: SUGGESTION });
    // Shown, never set by itself.
    expect(onAdopt).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(onAdopt).toHaveBeenCalledWith("mx.mine.example");
  });

  it("offers nothing when the suggestion is the stored id already", async () => {
    suggest.mockResolvedValue({ authservId: "mx.mine.example", mailCount: 12 });
    render(
      <MailAuthservField
        value="mx.mine.example"
        stored="mx.mine.example"
        hasSource
        disabled={false}
        onChange={vi.fn()}
        onAdopt={vi.fn()}
      />
    );
    await waitFor(() => expect(suggest).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: SUGGESTION })).toBeNull();
  });
});
