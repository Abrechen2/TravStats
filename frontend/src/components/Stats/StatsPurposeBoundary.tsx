import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { isPurpose, type Purpose } from "../../shared/purpose";
import { setStatsPurpose } from "../../lib/stats/statsPurpose";

const StatsPurposeContext = createContext<Purpose | undefined>(undefined);
export const useStatsPurpose = (): Purpose | undefined => useContext(StatsPurposeContext);

/** Remount all statistics when the URL group changes so every hook refetches. */
export default function StatsPurposeBoundary({ children }: { children: ReactNode }): JSX.Element {
  const [params] = useSearchParams();
  const value = params.get("purpose");
  const purpose = isPurpose(value) ? value : undefined;
  useLayoutEffect(() => {
    setStatsPurpose(purpose);
    return () => setStatsPurpose(undefined);
  }, [purpose]);
  return (
    <StatsPurposeContext.Provider value={purpose}>
      <div key={purpose ?? "all"}>{children}</div>
    </StatsPurposeContext.Provider>
  );
}
