import { selectFurthestPoints, type FurthestPoint } from "../furthestPoints";

const pt = (over: Partial<FurthestPoint>): FurthestPoint => ({
  kind: "airport",
  lat: 0,
  lon: 0,
  name: null,
  ...over,
});

describe("selectFurthestPoints", () => {
  it("answers null, never a zero, when nothing is located", () => {
    expect(selectFurthestPoints([])).toEqual({ northernmost: null, southernmost: null });
    expect(selectFurthestPoints([pt({ lat: NaN })])).toEqual({
      northernmost: null,
      southernmost: null,
    });
  });

  it("ignores impossible longitudes and permits both sides of the date line", () => {
    const north = pt({ lat: 60, lon: 180 });
    const south = pt({ lat: -60, lon: -180 });
    const bad = [pt({ lat: 89, lon: 181 }), pt({ lat: -89, lon: -181 })];
    expect(selectFurthestPoints([...bad, north, south])).toEqual({
      northernmost: north,
      southernmost: south,
    });
  });

  it("takes the highest and the lowest latitude across kinds", () => {
    const res = selectFurthestPoints([
      pt({ lat: 60, iata: "OSL" }),
      pt({ kind: "port", lat: 78.2, name: "Longyearbyen" }),
      pt({ kind: "lodging", lat: -54.8, name: "Ushuaia Inn", refId: "l1" }),
    ]);
    expect(res.northernmost?.name).toBe("Longyearbyen");
    expect(res.southernmost?.name).toBe("Ushuaia Inn");
  });

  it("keeps a point at latitude 0 when it is the only one", () => {
    expect(selectFurthestPoints([pt({ lat: 0, iata: "QIT" })]).northernmost?.iata).toBe("QIT");
  });

  it("keeps the same evidence for repeated visits to the same port", () => {
    const a = pt({ kind: "port", source: { kind: "ferry", id: "a" } });
    const b = pt({ kind: "port", source: { kind: "ferry", id: "b" } });
    for (const rows of [
      [a, b],
      [b, a],
    ]) {
      expect(selectFurthestPoints(rows)).toEqual({ northernmost: a, southernmost: a });
    }
  });

  it("breaks a tie the same way whatever the input order", () => {
    const a = pt({ kind: "place", lat: 70, name: "B", refId: "p2" });
    const b = pt({ kind: "airport", lat: 70, iata: "TOS" });
    const c = pt({ kind: "place", lat: 70, name: "A", refId: "p1" });
    const fwd = selectFurthestPoints([a, b, c]).northernmost;
    const rev = selectFurthestPoints([c, b, a]).northernmost;
    expect(fwd).toEqual(rev);
    expect(fwd?.kind).toBe("airport");
  });
});
