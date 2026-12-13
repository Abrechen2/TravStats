import { useQueryState, type QueryCodec } from "../../hooks/useQueryState";

const UNCONFIRMED_PARAM: QueryCodec<boolean> = {
  parse: (raw) => raw === "true",
  format: (value) => String(value),
};

/** The logbook's "only flights whose times were never proven" filter, kept in the URL. */
export const useUnconfirmedFilter = () => useQueryState("unconfirmed", false, UNCONFIRMED_PARAM);
