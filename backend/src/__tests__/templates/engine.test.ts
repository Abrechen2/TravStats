import { applyTemplate } from "../../services/parsers/templates/engine";
import type { AirlineTemplate } from "../../services/parsers/templates/types";

const mockTemplate: AirlineTemplate = {
  airline: "TestAir",
  iata: "TA",
  version: "2024-01",
  from: ["@testair.com"],
  subject: [],
  selectors: {
    flightNumber: ".flight-number",
    departureCode: ".dep-code",
    pnr: ".pnr",
  },
  transforms: {},
  testCases: [],
};

const mockHtml = `
  <html><body>
    <span class="flight-number">TA1234</span>
    <span class="dep-code">FRA</span>
    <span class="pnr">ABC123</span>
  </body></html>
`;

describe("applyTemplate", () => {
  it("extracts fields using CSS selectors", () => {
    const result = applyTemplate(mockTemplate, "", mockHtml);
    expect(result.flightNumber).toBe("TA1234");
    expect(result.departureCode).toBe("FRA");
    expect(result.bookingReference).toBe("ABC123");
    expect(result.parserTemplate).toBe("TA");
  });

  it("takes the first match, decodes entities and reads empty fields from data-value", () => {
    const result = applyTemplate(
      {
        ...mockTemplate,
        selectors: {
          flightNumber: ".legacy, td.flight",
          pnr: "[data-value]",
          coPassengers: ".names",
        },
      },
      "",
      '<table><tr><td class="flight">TA<strong>1234</strong></td></tr></table>' +
        '<span class="legacy">other</span><span data-value=" ABC123 "></span>' +
        '<p class="names">Fran&ccedil;ois, Alex; Jos&eacute;</p>'
    );
    expect(result).toMatchObject({
      flightNumber: "TA1234",
      bookingReference: "ABC123",
      coPassengers: ["François", "Alex", "José"],
    });
  });

  it("applies transform functions to values", () => {
    const templateWithTransform: AirlineTemplate = {
      ...mockTemplate,
      transforms: { flightNumber: "lowercase" },
    };
    const result = applyTemplate(templateWithTransform, "", mockHtml);
    expect(result.flightNumber).toBe("ta1234");
  });

  it("returns undefined for fields with no matching selector", () => {
    const textOnlyTemplate: AirlineTemplate = {
      ...mockTemplate,
      selectors: { flightNumber: ".nonexistent" },
    };
    const result = applyTemplate(textOnlyTemplate, "Flight TA1234", "");
    expect(result.flightNumber).toBeUndefined();
  });

  it("populates missing array for critical fields not found", () => {
    const result = applyTemplate(mockTemplate, "", "");
    expect(result.missing).toContain("flightNumber");
  });
});
