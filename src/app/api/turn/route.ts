// POST /api/turn: a session id and one answer come in, one graded turn goes out.

import { ProberError } from "@/lib/server/errors";
import { errorResponse } from "@/lib/server/respond";
import { TurnRequestSchema } from "@/lib/server/schemas";
import { runTurn } from "@/lib/server/turn";

export async function POST(request: Request): Promise<Response> {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ProberError("bad_json", "The request body was not valid JSON.", 400);
    }
    const parsed = TurnRequestSchema.safeParse(body);
    if (!parsed.success) throw new ProberError("bad_request", "The request was missing a session id.", 400);

    const { session_id, answer, idk, give_up } = parsed.data;
    return Response.json(await runTurn({ sessionId: session_id, answer, idk, giveUp: give_up }));
  } catch (err) {
    return errorResponse(err);
  }
}
