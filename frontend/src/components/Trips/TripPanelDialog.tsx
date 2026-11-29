import type { JSX, ReactNode } from "react";

import Dialog from "../ui/Dialog";

/** A dialog that holds one of the trip's rarely used panels (origin, purpose) opened from "Mehr". */
export default function TripPanelDialog({
  title,
  testId,
  onClose,
  children,
}: {
  title: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <Dialog open title={title} maxWidth={560} onClose={onClose}>
      <div data-testid={testId}>{children}</div>
    </Dialog>
  );
}
