import type { RequestHandler } from "express";
import { AppError } from "./errorHandler";

// PostgreSQL text and JSONB cannot represent NUL. Walk parsed JSON and forms
// iteratively so deeply nested input does not overflow the call stack. Raw
// uploads (including signed ingest bodies) belong to their own parsers.
function containsNullByte(value: unknown): boolean {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "string") {
      if (item.includes("\0")) return true;
    } else if (item && typeof item === "object" && !Buffer.isBuffer(item)) {
      for (const key of Object.keys(item)) {
        if (key.includes("\0")) return true;
        pending.push((item as Record<string, unknown>)[key]);
      }
    }
  }
  return false;
}

export const rejectNullBytes: RequestHandler = (req, _res, next) => {
  // Preserve the admin log reader's public filename error. The middleware
  // is mounted at /api, so req.path starts at the version segment.
  if (/^\/v1\/admin\/logging\/files\/[^/]*(?:%00|\0)/i.test(req.path)) {
    return next(new AppError("Invalid log file name", 400, "LOG_FILE_INVALID_NAME"));
  }
  // originalUrl covers both the encoded path and query before router decoding.
  if (
    req.originalUrl.includes("%00") ||
    req.originalUrl.includes("\0") ||
    containsNullByte(req.body)
  ) {
    return next(new AppError("Text cannot contain a null byte", 400, "VALIDATION_FAILED"));
  }
  next();
};
