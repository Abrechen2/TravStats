/**
 * What a log line may say about a thrown error without repeating the data that
 * caused it. A Prisma error's message quotes the call — a validation error
 * prints its whole argument object, a driver error the offending row — so a
 * failed write of a document, a mail or a position put that payload into
 * error.log. Here an error is reduced to its class, its stable code and the
 * model it concerns; the stack keeps its frames but loses the message line.
 */

const MAX_TEXT = 120;

export interface LoggableError {
  name: string;
  code?: string;
  kind?: string;
  model?: string;
  stack?: string;
}

export function isPrismaError(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" && name.startsWith("PrismaClient");
}

const short = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value.slice(0, MAX_TEXT) : undefined;

/** The frames of a stack, without the message line(s) it starts with. */
export function framesOnly(stack: unknown): string | undefined {
  if (typeof stack !== "string") return undefined;
  const first = stack.indexOf("\n    at ");
  return first === -1 ? undefined : stack.slice(first + 1);
}

export function errorForLog(error: unknown, withStack = false): LoggableError {
  const e = (error ?? {}) as {
    name?: unknown;
    code?: unknown;
    kind?: unknown;
    meta?: { modelName?: unknown };
    stack?: unknown;
  };
  return {
    name: short(e.name) ?? typeof error,
    ...(short(e.code) ? { code: short(e.code) } : {}),
    ...(short(e.kind) ? { kind: short(e.kind) } : {}),
    ...(short(e.meta?.modelName) ? { model: short(e.meta?.modelName) } : {}),
    ...(withStack && framesOnly(e.stack) ? { stack: framesOnly(e.stack) } : {}),
  };
}
