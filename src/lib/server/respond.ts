import type { ApiError } from "../types";
import { toProberError } from "./errors";

export function errorResponse(err: unknown): Response {
  const e = toProberError(err);
  const body: ApiError = { error: e.message, code: e.code };
  return Response.json(body, { status: e.status });
}
