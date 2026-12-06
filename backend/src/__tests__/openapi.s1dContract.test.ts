import "../services/openapi/paths";
import { buildOpenApiDocument } from "../services/openapi/registry";
import { JOB_KINDS } from "../services/jobs/jobRegistry";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const doc = buildOpenApiDocument() as unknown as Json;
const resolve = (schema: Json): Json =>
  schema.$ref ? (doc.components.schemas[schema.$ref.split("/").pop() as string] as Json) : schema;
const body = (path: string, method: string, status: string) =>
  resolve(doc.paths[path][method].responses[status].content["application/json"].schema);

describe("S1d: contract gaps the app met are declared", () => {
  it("GET /place-lists/curated declares its rows (it was a bare 'Catalogue')", () => {
    const rows = body("/place-lists/curated", "get", "200").properties.data.items as Json;
    expect(Object.keys(resolve(rows).properties)).toEqual(
      expect.arrayContaining(["key", "name", "icon", "itemCount", "tickedCount", "subscribed"])
    );
  });

  it("GET /place-lists/smart/defaults declares every numeric field of a rule", () => {
    const data = resolve(body("/place-lists/smart/defaults", "get", "200").properties.data);
    expect(Object.keys(data.properties)).toEqual(
      expect.arrayContaining([
        "minDwellMinutes",
        "maxDwellMinutes",
        "maxDistanceM",
        "autoAcceptDistanceM",
        "autoAccept",
      ])
    );
  });

  it("GET /jobs/{id} lists every job kind, photo-link runs included (the enum was a stale copy)", () => {
    const data = resolve(body("/jobs/{id}", "get", "200").properties.data);
    expect(data.properties.kind.enum).toEqual([...JOB_KINDS]);
    expect(data.properties.kind.enum).toEqual(
      expect.arrayContaining(["placeVisitPhotos.autoLink", "placeVisitPhotos.trim"])
    );
  });

  it("POST /uploads/receipt declares its multipart body with the `receipt` part", () => {
    const op = doc.paths["/uploads/receipt"].post;
    const schema = resolve(op.requestBody.content["multipart/form-data"].schema);
    expect(Object.keys(schema.properties)).toEqual(["receipt"]);
  });
});
