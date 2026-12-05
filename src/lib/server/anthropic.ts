// One helper for both model calls. Every request has the same model, tools, system
// prompt, thinking and effort settings, and starts with the same cached PDF block,
// so the prompt cache written at ingest is read on every turn.

import Anthropic from "@anthropic-ai/sdk";
import type { ZodType } from "zod";
import type { CallMeta } from "../types";
import { ProberError, toProberError } from "./errors";
import { SYSTEM_PROMPT, TOOLS } from "./prompts";

type BlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
type Message = Anthropic.Beta.Messages.BetaMessage;
type ToolUse = Anthropic.Beta.Messages.BetaToolUseBlock;
type StreamParams = Parameters<Anthropic.Beta.Messages["stream"]>[0];

const DEFAULT_MODEL = "claude-opus-5-5";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];

export function modelId(): string {
  return process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_MODEL;
}

function effort(): Effort | null {
  const raw = process.env.PROBER_EFFORT?.trim().toLowerCase();
  if (raw === "off") return null;
  return (EFFORTS as readonly string[]).includes(raw ?? "") ? (raw as Effort) : "medium";
}

// Request features that can be switched off if the API rejects them (an older model
// set in ANTHROPIC_MODEL, or a platform without a feature). A switch stays off for the
// life of the process, so the ingest call and every turn keep sending the same prefix.
interface Features {
  fallbacks: boolean;
  strict: boolean;
  effort: boolean;
  thinking: boolean;
  longCache: boolean;
}
// On globalThis so both API routes share one set of switches.
const featureStore = globalThis as typeof globalThis & { __proberFeatures?: Features };
const features: Features = (featureStore.__proberFeatures ??= {
  // Server-side refusal fallback: if a safety classifier declines a paper (it can happen
  // with biology or security papers), the API retries on the model Anthropic recommends.
  fallbacks: process.env.PROBER_FALLBACKS?.trim().toLowerCase() !== "off",
  strict: true,
  effort: true,
  thinking: true,
  longCache: true,
});
type Feature = keyof Features;

const REJECTED_BY: [Feature, RegExp][] = [
  ["fallbacks", /fallback/i],
  ["strict", /strict|input_schema|json schema/i],
  ["effort", /effort|output_config/i],
  ["thinking", /thinking/i],
  ["longCache", /ttl/i],
];

let client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!client) client = new Anthropic({ maxRetries: 2, timeout: 5 * 60 * 1000 });
  return client;
}

/** The PDF as a document block with a cache breakpoint. Always the first block of the first message. */
export function pdfBlock(base64: string): BlockParam {
  return {
    type: "document",
    source: { type: "base64", media_type: "application/pdf", data: base64 },
    cache_control: { type: "ephemeral", ttl: "1h" },
  };
}

export function cachedText(text: string): BlockParam {
  return { type: "text", text, cache_control: { type: "ephemeral", ttl: "1h" } };
}

export function text(text: string): BlockParam {
  return { type: "text", text };
}

/** Readers can take minutes per answer, so the cache lives for an hour unless the API refuses that. */
function withCacheTtl(content: BlockParam[]): BlockParam[] {
  if (features.longCache) return content;
  return content.map((block) =>
    "cache_control" in block && block.cache_control ? { ...block, cache_control: { type: "ephemeral" as const } } : block,
  );
}

function buildParams(content: BlockParam[], maxTokens: number): StreamParams {
  const eff = effort();
  return {
    model: modelId(),
    max_tokens: maxTokens,
    system: [{ type: "text", text: SYSTEM_PROMPT }],
    tools: features.strict ? TOOLS : TOOLS.map((tool) => ({ ...tool, strict: false })),
    // Current models reject forced tool_choice, so the call is steered by the prompt,
    // schema-checked by strict tools, and verified (with one retry) by callTool.
    tool_choice: { type: "auto", disable_parallel_tool_use: true },
    ...(features.thinking ? { thinking: { type: "adaptive" as const } } : {}),
    ...(eff && features.effort ? { output_config: { effort: eff } } : {}),
    ...(process.env.PROBER_SPEED?.trim().toLowerCase() === "fast" ? { speed: "fast" as const } : {}),
    ...(features.fallbacks ? { fallbacks: "default" as const, betas: [FALLBACK_BETA] } : {}),
    messages: [{ role: "user", content: withCacheTtl(content) }],
  };
}

/**
 * One streamed request. Streaming keeps the connection alive while the model reads a
 * whole paper; only the final message is used.
 */
async function send(content: BlockParam[], maxTokens: number): Promise<Message> {
  for (;;) {
    try {
      return await getClient().beta.messages.stream(buildParams(content, maxTokens)).finalMessage();
    } catch (err) {
      if (!(err instanceof Anthropic.BadRequestError)) throw err;
      const rejected = REJECTED_BY.find(([name, pattern]) => features[name] && pattern.test(err.message));
      if (!rejected) throw err;
      features[rejected[0]] = false;
      console.warn(`[prober] the API rejected "${rejected[0]}"; continuing without it: ${err.message}`);
    }
  }
}

export interface ToolCallResult<T> {
  data: T;
  meta: CallMeta;
}

/**
 * Ask the model to call `toolName` and return its validated input.
 * `check` may return a list of problems to send back for one more attempt.
 */
export async function callTool<T>(args: {
  toolName: string;
  content: BlockParam[];
  maxTokens: number;
  schema: ZodType<T>;
  check?: (data: T) => string[];
  /** Accept the last attempt even if `check` still reports problems. */
  acceptOnFinalAttempt?: (data: T) => boolean;
}): Promise<ToolCallResult<T>> {
  const { toolName, content, maxTokens, schema, check, acceptOnFinalAttempt } = args;
  const started = Date.now();
  const attempts = 2;
  let nudge: string | null = null;
  let lastProblem = "The model did not return a usable result.";
  const meta: CallMeta = {
    model: modelId(),
    ms: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  };

  for (let attempt = 1; attempt <= attempts; attempt++) {
    // A retry appends its note after everything else, so the cached prefix is untouched.
    const blocks = nudge ? [...content, text(nudge)] : content;
    let message: Message;
    try {
      message = await send(blocks, maxTokens);
    } catch (err) {
      throw toProberError(err);
    }

    const u = message.usage;
    meta.model = message.model;
    meta.input_tokens += u.input_tokens ?? 0;
    meta.output_tokens += u.output_tokens ?? 0;
    meta.cache_read_input_tokens += u.cache_read_input_tokens ?? 0;
    meta.cache_creation_input_tokens += u.cache_creation_input_tokens ?? 0;
    meta.ms = Date.now() - started;
    console.log(
      `[prober] ${toolName} attempt ${attempt}: stop=${message.stop_reason} model=${message.model} in=${u.input_tokens} cache_read=${u.cache_read_input_tokens ?? 0} cache_write=${u.cache_creation_input_tokens ?? 0} out=${u.output_tokens} ${meta.ms}ms`,
    );

    if (message.stop_reason === "refusal") {
      const category = message.stop_details?.category;
      throw new ProberError(
        "refusal",
        `The model declined to work on this paper${category ? ` (safety category: ${category})` : ""}. Try a different paper.`,
        422,
      );
    }
    if (message.stop_reason === "max_tokens") {
      lastProblem = "The model ran out of output space.";
      nudge = `Your previous attempt was cut off. Call ${toolName} now and keep every field concise.`;
      continue;
    }

    const call = message.content.find((b): b is ToolUse => b.type === "tool_use" && b.name === toolName);
    if (!call) {
      lastProblem = "The model answered without calling the tool.";
      nudge = `Your previous reply did not call ${toolName}. Respond only by calling ${toolName}.`;
      continue;
    }

    const parsed = schema.safeParse(call.input);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).slice(0, 8);
      lastProblem = `The model's output failed validation: ${issues.join("; ")}`;
      nudge = `Your previous ${toolName} call was invalid: ${issues.join("; ")}. Call ${toolName} again with these fixed.`;
      continue;
    }

    const problems = check ? check(parsed.data) : [];
    if (problems.length === 0) return { data: parsed.data, meta };
    if (attempt === attempts && acceptOnFinalAttempt?.(parsed.data)) {
      console.warn(`[prober] accepting ${toolName} output with unresolved issues: ${problems.join("; ")}`);
      return { data: parsed.data, meta };
    }
    lastProblem = problems.join("; ");
    nudge = `Your previous ${toolName} call had these problems: ${problems.join("; ")}. Call ${toolName} again with them fixed.`;
  }

  console.error(`[prober] ${toolName} failed: ${lastProblem}`);
  throw new ProberError("model_output", `${lastProblem} Please try again.`, 502);
}
