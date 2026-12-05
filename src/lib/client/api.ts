import type { IngestResponse, TurnResponse } from "../types";

export class ApiFailure extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number,
  ) {
    super(message);
    this.name = "ApiFailure";
  }
}

async function readJson<T>(res: Response): Promise<T> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // Not JSON: the server crashed or something in between answered.
  }
  if (!res.ok) {
    const b = body as { error?: string; code?: string } | null;
    throw new ApiFailure(b?.error ?? `The server returned an error (${res.status}).`, b?.code ?? "http_error", res.status);
  }
  if (body === null) throw new ApiFailure("The server sent an unreadable response.", "bad_response", res.status);
  return body as T;
}

async function post(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { method: "POST", ...init });
  } catch {
    throw new ApiFailure("Could not reach the Prober server. Is it still running?", "network", 0);
  }
}

export async function ingest(file: File, pages: number | null): Promise<IngestResponse> {
  const form = new FormData();
  form.append("file", file);
  if (pages) form.append("pages", String(pages));
  return readJson<IngestResponse>(await post("/api/ingest", { body: form }));
}

export interface TurnPayload {
  answer?: string;
  idk?: boolean;
  give_up?: boolean;
}

export async function sendTurn(sessionId: string, payload: TurnPayload): Promise<TurnResponse> {
  return readJson<TurnResponse>(
    await post("/api/turn", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, ...payload }),
    }),
  );
}
