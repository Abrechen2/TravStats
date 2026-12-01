import { withOnlyRecordedParameter } from "../onlyRecorded";

it("documents purpose on statistics, domain stats and evidence reads", () => {
  const doc = withOnlyRecordedParameter({
    openapi: "3.0.0",
    info: { title: "test", version: "1" },
    paths: Object.fromEntries(
      ["/stats/page", "/stats/summary", "/rail/stats", "/evidence/{kind}/{key}"].map((path) => [
        path,
        { get: { responses: {} } },
      ])
    ),
  });
  for (const item of Object.values(doc.paths)) {
    expect(item?.get?.parameters).toContainEqual(
      expect.objectContaining({
        name: "purpose",
        in: "query",
        schema: { type: "string", enum: ["all", "business", "private"], default: "all" },
      })
    );
  }
});
