import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";

/** The stay card with its ⓘ already opened: evidence and form, as these tests read them. */
export function renderOpen(ui: ReactElement) {
  const view = render(ui);
  const toggle = screen.queryByTestId("stay-details-toggle");
  if (toggle) fireEvent.click(toggle);
  return view;
}
