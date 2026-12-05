import Anthropic from "@anthropic-ai/sdk";

/** An error with a message that is safe and useful to show in the UI. */
export class ProberError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 500,
  ) {
    super(message);
    this.name = "ProberError";
  }
}

const NO_KEY =
  "No Anthropic API key found. Add ANTHROPIC_API_KEY=... to .env.local in the project root and restart the server.";

export function hasCredentials(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

export function toProberError(err: unknown): ProberError {
  if (err instanceof ProberError) return err;
  if (err instanceof Anthropic.AuthenticationError) {
    return new ProberError(
      "bad_api_key",
      hasCredentials() ? "The Anthropic API rejected the API key. Check ANTHROPIC_API_KEY in .env.local." : NO_KEY,
      401,
    );
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return new ProberError("forbidden", "This API key is not allowed to use the configured model. Check ANTHROPIC_MODEL.", 403);
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new ProberError("model_not_found", "The configured model was not found. Check ANTHROPIC_MODEL in .env.local.", 502);
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new ProberError("rate_limited", "The Anthropic API is rate limiting this key. Wait a moment and try again.", 429);
  }
  if (err instanceof Anthropic.BadRequestError) {
    return new ProberError("bad_request", `The Anthropic API rejected the request: ${err.message}`, 502);
  }
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new ProberError("timeout", "The model took too long to respond. Try again.", 504);
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new ProberError("network", "Could not reach the Anthropic API. Check the network connection and try again.", 502);
  }
  if (err instanceof Anthropic.APIError) {
    return new ProberError("api_error", `The Anthropic API returned an error (${err.status ?? "unknown"}). Try again.`, 502);
  }
  if (!hasCredentials()) return new ProberError("no_api_key", NO_KEY, 500);
  console.error("[prober] unexpected error", err);
  return new ProberError("internal", "Something went wrong on the server. Check the server log and try again.", 500);
}
