import "../services/openapi/paths";
import { buildOpenApiDocument } from "../services/openapi/registry";

/** MAIL_RESULT_STALE was thrown by apply-update / apply-cancellation but not published (rc.59). */
type Op = { description?: string; responses: Record<string, { description?: string }> };
const doc = buildOpenApiDocument() as unknown as { paths: Record<string, Record<string, Op>> };

describe("OpenAPI: mail import result action errors", () => {
  for (const action of ["apply-update", "apply-cancellation"]) {
    it(`publishes 409 MAIL_RESULT_STALE next to ALREADY_RECORDED on ${action}`, () => {
      const op = doc.paths[`/mail-intake/results/{resultId}/${action}`].post;
      expect(op.responses["409"].description).toContain("MAIL_RESULT_STALE");
      expect(op.responses["409"].description).toContain("ALREADY_RECORDED");
      expect(op.description).toContain("MAIL_RESULT_STALE");
    });
  }
});
