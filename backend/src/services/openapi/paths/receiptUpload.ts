import { z } from "zod";
import { registry } from "../registry";
import { errorContent } from "./shared";

registry.registerPath({
  method: "post",
  path: "/uploads/receipt",
  summary: "Upload a receipt",
  description:
    "`multipart/form-data` with ONE file in the part `receipt` (JPEG, PNG, WebP or PDF; checked by magic numbers, not by the claimed mimetype). The file is kept as a document of kind `invoice`.",
  tags: ["Misc"],
  request: {
    body: {
      required: true,
      content: {
        "multipart/form-data": {
          schema: z.object({ receipt: z.string().openapi({ format: "binary" }) }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "Uploaded",
      content: {
        "application/json": {
          schema: z.object({
            success: z.literal(true),
            receiptUrl: z.string(),
            filename: z.string(),
            size: z.number().int(),
            mimetype: z.string(),
          }),
        },
      },
    },
    400: { description: "Invalid input", content: errorContent },
  },
});
