import "../services/openapi/paths";
import { buildOpenApiDocument } from "../services/openapi/registry";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const doc = buildOpenApiDocument() as unknown as Json;

/** The published request properties of an operation, `$ref` and `allOf` followed. */
function props(schema: Json): Json {
  const s: Json = schema.$ref
    ? doc.components.schemas[schema.$ref.split("/").pop() as string]
    : schema;
  return Object.assign({}, s.properties, ...(s.allOf ?? []).map(props));
}
const body = (path: string, method: string): Json =>
  props(doc.paths[path][method].requestBody.content["application/json"].schema);

describe("a day-only flight passes the PUBLISHED schema (S1)", () => {
  it.each([
    ["/flights", "post"],
    ["/flights/{id}", "put"],
  ])("%s %s publishes a pattern that accepts YYYY-MM-DD and the wall clock", (path, method) => {
    const props = body(path, method);
    for (const key of ["departureLocal", "arrivalLocal"]) {
      const re = new RegExp(props[key].pattern);
      expect(re.test("2026-12-10")).toBe(true);
      expect(re.test("2026-12-10T09:30")).toBe(true);
      expect(re.test("2026-12-10T09:30:15")).toBe(true);
      expect(re.test("10.12.2026")).toBe(false);
      expect(props[key].description).toMatch(/DATE_ONLY/);
    }
    expect(props.depTimeSemantics.enum).toEqual(["UTC", "DATE_ONLY", "UNKNOWN"]);
    expect(props.arrTimeSemantics.enum).toEqual(["UTC", "DATE_ONLY", "UNKNOWN"]);
  });
});

describe("PATCH /ferry/{id} documents both precondition forms (S1)", () => {
  it("declares the If-Match header and keeps the body baseVersion", () => {
    const op = doc.paths["/ferry/{id}"].patch;
    const headers = (op.parameters as Json[]).filter((p) => p.in === "header");
    expect(headers.map((h) => h.name.toLowerCase())).toContain("if-match");
    expect(Object.keys(body("/ferry/{id}", "patch"))).toContain("baseVersion");
  });
});
