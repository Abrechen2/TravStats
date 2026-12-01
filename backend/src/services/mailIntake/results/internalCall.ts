/**
 * Runs an existing route handler for the account, in-process. The mail import's actions create
 * and change entries through exactly the handlers the clients use, so validation, duplicate
 * checks, share propagation and document filing stay in one place instead of a second copy.
 */
import type { NextFunction, Response } from "express";

import type { AuthRequest } from "../../../middleware/auth";

type Handler = (req: AuthRequest, res: Response, next: NextFunction) => Promise<void> | void;

export interface HandlerAnswer {
  status: number;
  body: Record<string, unknown>;
}

export async function callHandler(
  handler: Handler,
  input: { userId: string; body?: unknown; params?: Record<string, string> }
): Promise<HandlerAnswer> {
  let status = 200;
  let body: Record<string, unknown> = {};
  let failure: unknown = null;
  const res = {
    status(code: number) {
      status = code;
      return res;
    },
    json(value: unknown) {
      body = (value ?? {}) as Record<string, unknown>;
      return res;
    },
    send(value?: unknown) {
      if (value && typeof value === "object") body = value as Record<string, unknown>;
      return res;
    },
    end() {
      return res;
    },
    setHeader() {
      return res;
    },
  } as unknown as Response;
  const req = {
    userId: input.userId,
    body: input.body ?? {},
    params: input.params ?? {},
    query: {},
    headers: {},
    // A handler reading a request header (a sync precondition) finds none: an in-process call
    // carries no client state.
    get: () => undefined,
    header: () => undefined,
  } as unknown as AuthRequest;
  await handler(req, res, (error?: unknown) => {
    failure = error ?? null;
  });
  if (failure) throw failure;
  return { status, body };
}
