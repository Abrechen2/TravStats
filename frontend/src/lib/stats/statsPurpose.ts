import type { Purpose } from "../../shared/purpose";
let active: Purpose | undefined;
export const setStatsPurpose = (purpose: Purpose | undefined): void => {
  active = purpose;
};
export function statsPurposeFor(method?: string, url?: string): Purpose | undefined {
  return (method ?? "get").toLowerCase() === "get" &&
    /^\/?(stats|evidence|achievements|flights|cruises|trips|rail|bus|ferry|rentals|lodging|places|tours|roadtrips)(\/|\?|$)/.test(
      url ?? ""
    )
    ? active
    : undefined;
}
