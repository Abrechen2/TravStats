import "../services/openapi/paths";
import { buildOpenApiDocument } from "../services/openapi/registry";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const doc = buildOpenApiDocument() as unknown as Json;
const json = (path: string, status = "200") =>
  doc.paths[path].get.responses[status].content["application/json"].schema as Json;
const resolve = (schema: Json): Json =>
  schema.$ref ? (doc.components.schemas[schema.$ref.split("/").pop() as string] as Json) : schema;

/** Property names of a schema, through `$ref` and `allOf`. */
const props = (schema: Json): string[] => {
  const s = resolve(schema);
  return [...Object.keys(s.properties ?? {}), ...(s.allOf ?? []).flatMap(props)];
};

describe("S1 contract fields are declared, not just sent", () => {
  it("GET /trips list rows declare travelDay, daysUntil, totalDistanceKm and the page `today`", () => {
    const body = resolve(json("/trips"));
    expect(Object.keys(body.properties)).toContain("today");
    const row = body.properties.trips.items as Json;
    for (const key of ["travelDay", "daysUntil", "totalDistanceKm", "dayRule", "flights"]) {
      expect(props(row)).toContain(key);
    }
  });

  it("flight, cruise and stay reads declare their phase / day fields", () => {
    const next = resolve(json("/flights/next"));
    expect(Object.keys(resolve(next.properties.flight).properties ?? {})).toEqual(
      expect.arrayContaining(["phase", "daysUntil"])
    );
    expect(Object.keys(doc.components.schemas.Flight.properties)).toContain("phase");
    expect(Object.keys(doc.components.schemas.Cruise.properties)).toEqual(
      expect.arrayContaining(["travelDay", "daysUntil"])
    );
    expect(Object.keys(doc.components.schemas.Stay.properties)).toEqual(
      expect.arrayContaining(["travelDay", "night", "daysUntil"])
    );
  });
});
