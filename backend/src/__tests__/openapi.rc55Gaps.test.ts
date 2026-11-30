import "../services/openapi/paths";
import { buildOpenApiDocument } from "../services/openapi/registry";

/** Two fields the Companion found on the wire but not in the spec (rc.55). */
type Node = { properties?: Record<string, Node>; items?: Node };
type Doc = { paths: Record<string, Record<string, { responses: Record<string, unknown> }>> };
const doc = buildOpenApiDocument() as unknown as Doc;

function okData(path: string): Node {
  const res = doc.paths[path].get.responses["200"] as {
    content: { "application/json": { schema: Node } };
  };
  return res.content["application/json"].schema.properties!.data;
}

describe("OpenAPI rc.55 gaps", () => {
  it("publishes `shown` on GET /provenance/notices", () => {
    expect(okData("/provenance/notices").properties?.shown).toMatchObject({ type: "integer" });
  });

  it("names `evidence` on a stay suggestion of GET /dawarich-stays", () => {
    const evidence = okData("/dawarich-stays").items?.properties?.evidence;
    expect(evidence?.properties).toHaveProperty("coveredBy");
    expect(evidence?.properties).toHaveProperty("zone");
  });
});

describe("OpenAPI rc.58 mail-intake contract gaps", () => {
  it("lists the mail-intake job kinds and the source-error codes on GET /jobs/{id}", () => {
    const job = okData("/jobs/{id}") as Node & {
      properties: Record<string, Node & { enum?: string[]; description?: string }>;
    };
    expect(job.properties.kind.enum).toEqual(
      expect.arrayContaining(["mailIntake.import", "mailIntake.scan"])
    );
    const code = (
      job.properties.error as Node & { properties: Record<string, { description?: string }> }
    ).properties.code;
    expect(code.description).toContain("auth_failed");
    expect(code.description).toContain("blocked_host");
  });

  it("names evidence.explanation, uncertainties and visit on a stay suggestion", () => {
    const evidence = okData("/dawarich-stays").items?.properties?.evidence;
    for (const key of ["explanation", "uncertainties", "visit"])
      expect(evidence?.properties).toHaveProperty(key);
  });
});
