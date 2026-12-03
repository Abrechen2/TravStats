import { describe, it, expect, jest, afterEach, afterAll } from "@jest/globals";
import type { Request, Response, NextFunction } from "express";
import { prisma } from "../db";
import logger, { dbLogger } from "../utils/logger";
import { errorHandler } from "../middleware/errorHandler";
import { setLoggingRuntimeFlags } from "../utils/logging/runtimeFlags";
import { errorForLog } from "../utils/logging/errorForLog";

/**
 * A failing query must not write its arguments to error.log (review 2026-12-04, L1): Prisma's
 * message quotes the call, so a failed write of a document, a mail subject or a position put that
 * payload into the log. The log names the model, the action and the error code instead.
 */
describe("a failing query's log line carries no argument values", () => {
  const MARKER = "Geheimer-Betreff-4711";

  afterEach(() => {
    jest.restoreAllMocks();
    setLoggingRuntimeFlags({ httpRequests: false, databaseQueries: false });
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  const failingQuery = () =>
    prisma.user.create({
      // A wrong type makes Prisma refuse the call with a message that prints the arguments.
      data: { username: MARKER, passwordHash: 42 as unknown as string },
    });

  it.each([false, true])("database log (verbose query logging %s)", async (verbose) => {
    setLoggingRuntimeFlags({ httpRequests: false, databaseQueries: verbose });
    const error = jest.spyOn(dbLogger, "error");
    const warn = jest.spyOn(dbLogger, "warn");
    await expect(failingQuery()).rejects.toBeTruthy();
    const logged = JSON.stringify([...error.mock.calls, ...warn.mock.calls]);
    expect(error).toHaveBeenCalled();
    expect(logged).toContain("User");
    expect(logged).not.toContain(MARKER);
  });

  it("request error log", async () => {
    const thrown = await failingQuery().catch((e: unknown) => e);
    const error = jest.spyOn(logger, "error");
    const warn = jest.spyOn(logger, "warn");
    const json = jest.fn<Response["json"]>().mockReturnThis();
    await errorHandler(
      thrown as Error,
      {
        method: "POST",
        url: "/api/x",
        path: "/api/x",
        query: {},
        ip: "127.0.0.1",
        get: jest.fn(() => "ua") as unknown as Request["get"],
      } as unknown as Request,
      { status: jest.fn().mockReturnValue({ json }), json } as unknown as Response,
      jest.fn() as NextFunction
    );
    const logged = JSON.stringify([...error.mock.calls, ...warn.mock.calls]);
    expect(logged).toContain("Database query failed");
    expect(logged).not.toContain(MARKER);
  });

  it("the mail pipeline's error form keeps class and code, drops the message", () => {
    const e = Object.assign(new Error(`could not parse ${MARKER}`), { code: "E_PARSE" });
    expect(JSON.stringify(errorForLog(e))).not.toContain(MARKER);
    expect(errorForLog(e)).toMatchObject({ name: "Error", code: "E_PARSE" });
  });
});
