// A stand-in for the Anthropic Messages API, for testing the plumbing without a key.
// It is NOT a model: it returns a canned understanding map (written for the synthetic
// sample paper) and grades answers with keyword rules. Nothing it produces says
// anything about how the real model behaves.
//
//   node scripts/mock-anthropic.mjs [port]
//   ANTHROPIC_BASE_URL=http://127.0.0.1:8787 ANTHROPIC_API_KEY=mock npm run dev
//
// Keyword rules for answers: an answer containing "WRONG" is graded wrong, one
// containing "PARTIAL" partly right, anything else right. On purpose, the mock also
// misbehaves the way a model might, so the server's checks get exercised: it asks for
// two levels at once, invents an evidence quote, tries to pass "I understand", and
// always says done=true.

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const CANARY = "RUBRIC-CANARY";

const fig = (page, label, axes) => ({
  page,
  label,
  axes,
  independent_measurement: `${CANARY} independent measurement note for ${label}.`,
  if_claim_false: `${CANARY} what ${label} would look like if the claim were false.`,
});

const B = (category, title, page_refs, figure = null, required_level = 2) => ({
  category,
  title,
  page_refs,
  rubric: [`${CANARY} rubric point one for ${title}.`, `${CANARY} rubric point two for ${title}.`],
  common_misconceptions: [`${CANARY} misconception about ${title}.`],
  required_level,
  figure,
});

export const MOCK_MAP = {
  paper_title: "Measuring g with a smartphone pendulum: a classroom-scale test of the small-angle approximation",
  has_figures: true,
  opening_question: "Before I ask anything specific: tell me what you already know about this paper.",
  benchmarks: [
    B("question", "Why a matching value of g does not test the model", [1]),
    B("claim", "Period grows with amplitude as the finite-amplitude series predicts", [1], null, 4),
    B("method", "Timing swings from accelerometer peaks", [2], null, 3),
    B("method", "Measuring amplitude by video, apart from the timing", [2], null, 3),
    B("figure", "Figure 1: period squared against length", [2, 3], fig(2, "Figure 1", "x: length L (m); y: T^2 (s^2)"), 3),
    B("figure", "Figure 2: period ratio against release amplitude", [3], fig(3, "Figure 2", "x: amplitude (degrees); y: T/T0 (dimensionless)"), 4),
    B("figure", "Figure 3: the shuffled-label null test", [4], fig(4, "Figure 3", "x: fitted coefficient (per rad^2); y: count of shuffles"), 3),
    B("evidence", "How strongly the data reject a constant period", [3]),
    B("controls", "Ruling out air drag as the cause", [4]),
    B("limits", "What a single site and a 60 degree ceiling leave open", [5]),
    B("novelty", "What is new compared with earlier phone pendulums", [5]),
  ],
};

/** Sentences that really are in the sample paper, by page, for the "re-read this" pointers. */
const SAMPLE_PASSAGES = {
  1: "Only the amplitude scan can tell the two models apart.",
  2: "The angle therefore comes from a different instrument than the period and is not derived from the accelerometer trace.",
  3: "If the small-angle approximation were exact, every point would lie on the horizontal dashed line at 1.",
  4: "Drag could lengthen the period at large amplitude and imitate the effect.",
  5: "The value of g is limited by the length measurement and would not improve with more timing data.",
};

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function blocksOf(body) {
  const content = body.messages?.[0]?.content;
  return Array.isArray(content) ? content : [];
}

/** What a real request must look like. A failed check is returned as a 400, like the API would. */
function contractProblems(req, body) {
  const problems = [];
  const blocks = blocksOf(body);
  if (!req.headers["x-api-key"] && !req.headers.authorization) problems.push("no credentials header");
  if (!req.headers["anthropic-version"]) problems.push("no anthropic-version header");
  if (body.stream !== true) problems.push("stream must be true");
  if (!body.model) problems.push("model missing");
  if (!Number.isInteger(body.max_tokens)) problems.push("max_tokens missing");
  if (!Array.isArray(body.tools) || body.tools.length !== 2) problems.push("expected both tools on every request");
  if (body.tool_choice?.type !== "auto") problems.push("tool_choice must be auto (forced tool use is rejected by current models)");
  if (body.messages?.length !== 1 || body.messages[0].role !== "user") problems.push("expected one user message");
  const first = blocks[0];
  if (first?.type !== "document" || first.source?.media_type !== "application/pdf") problems.push("first block must be the PDF document");
  else if (!String(first.source.data).startsWith("JVBER")) problems.push("document data is not a base64 PDF");
  if (!first?.cache_control) problems.push("the PDF block has no cache_control breakpoint");
  if (JSON.stringify(body).length > 40 * 1024 * 1024) problems.push("request too large");
  return problems;
}

function parseTurn(text) {
  const state = JSON.parse(text.match(/<session_state>\n([\s\S]*?)\n<\/session_state>/)[1]);
  const asked = text.match(/<question_asked benchmark_id="([^"]+)" target_level="(\d)">/);
  const answer = text.match(/<reader_answer kind="(\w+)">\n([\s\S]*?)\n<\/reader_answer>/);
  const directives = text.match(/<directives>\n([\s\S]*?)\n<\/directives>/)[1];
  return {
    state,
    targetId: asked[1] === "none" ? null : asked[1],
    kind: answer[1],
    answer: answer[2],
    directives,
    figureDue: directives.match(/Ask about figure benchmark (b\d+)/)?.[1] ?? null,
    ladder: /Second miss in a row/.test(directives) ? "hint" : /Third miss in a row/.test(directives) ? "teach" : /first miss/.test(directives) ? "rephrase" : null,
  };
}

function firstWords(text, n) {
  return text.trim().split(/\s+/).slice(0, n).join(" ");
}

function mockTurn(turnText, map) {
  const t = parseTurn(turnText);
  const byId = new Map(map.benchmarks.map((b) => [b.id, b]));
  const levels = new Map(t.state.benchmarks.map((b) => [b.id, b]));
  const target = t.targetId ? byId.get(t.targetId) : null;
  const page = target?.page_refs?.[0] ?? 1;
  const grades = [];
  // Where to re-read. Misbehave: always send some, plus one on a page that does not exist.
  // The server must drop them all unless the answer was missed, hinted or taught.
  const look_at = [
    { page, quote: SAMPLE_PASSAGES[page] ?? SAMPLE_PASSAGES[1] },
    { page: 99, quote: "a passage on a page the paper does not have" },
  ];
  let bogus = null;
  let verdict = "right";
  let correction;

  if (t.kind === "ack") {
    // Misbehave: try to pass an acknowledgement. The server must refuse.
    if (target) grades.push({ benchmark_id: target.id, new_level: 4, evidence_quote: firstWords(t.answer, 2), status: "advanced" });
    correction = "Saying you understand is not evidence. Show it.";
  } else if (t.kind === "stuck") {
    verdict = "wrong";
    if (t.ladder === "hint") correction = `Hint: look at the second paragraph on page ${page} and ask what was measured with which instrument.`;
    else if (t.ladder === "teach") {
      correction = `Here is the point. The paper makes it on page ${page}: the two quantities come from different instruments, so one cannot produce the other.`;
      grades.push({ benchmark_id: target.id, new_level: levels.get(target.id).level, evidence_quote: "", status: "taught" });
    } else correction = "No problem. Let me ask it more simply.";
  } else if (/WRONG/.test(t.answer)) {
    verdict = "wrong";
    correction = `No. That is not what the paper reports; see page ${page}, where the measurement is described.`;
    if (target) grades.push({ benchmark_id: target.id, new_level: levels.get(target.id).level, evidence_quote: "", status: "corrected" });
  } else {
    const partial = /PARTIAL/.test(t.answer);
    verdict = partial ? "partial" : "right";
    correction = partial ? `Partly. You have the direction but not the size; page ${page} gives the number.` : `Yes. That matches page ${page}.`;
    // The opening answer touches the first three benchmarks; later answers touch their target.
    const touched = target ? [target.id] : map.benchmarks.slice(0, 3).map((b) => b.id);
    for (const id of touched) {
      // Misbehave: ask for two levels at once. The server must cap the rise at one.
      grades.push({ benchmark_id: id, new_level: Math.min(4, levels.get(id).level + 2), evidence_quote: firstWords(t.answer, 6), status: partial ? "held" : "advanced" });
    }
    // Misbehave: advance another benchmark on a quote the reader never wrote. The server must hold it.
    const bystander = map.benchmarks.find((b) => !touched.includes(b.id) && b.category === "novelty");
    if (bystander) {
      bogus = { benchmark_id: bystander.id, new_level: 4, evidence_quote: "this phrase was never written by the reader", status: "advanced" };
      grades.push(bogus);
    }
  }

  // Next question: follow the directives the server sent, the way the real prompt asks.
  const after = (id) => {
    // The invented-evidence grade is expected to be refused, so it does not count here.
    const g = grades.find((x) => x.benchmark_id === id && x.status === "advanced" && x !== bogus);
    const cur = levels.get(id);
    return { level: g ? Math.min(cur.level + 1, 4) : cur.level, required: cur.required_level, retest: cur.waiting_for_retest !== null };
  };
  const touchedNow = new Set(grades.filter((g) => g.status === "corrected" || g.status === "taught").map((g) => g.benchmark_id));
  const unfinished = map.benchmarks
    .map((b) => ({ id: b.id, ...after(b.id) }))
    .filter((b) => b.level < b.required || b.retest || touchedNow.has(b.id))
    .sort((x, y) => x.level / x.required - y.level / y.required);
  const holds = t.kind === "ack" || t.ladder === "rephrase" || t.ladder === "hint";
  let nextId;
  if (holds && target) nextId = target.id;
  else if (t.figureDue && !holds) nextId = t.figureDue;
  else nextId = (unfinished.find((b) => !touchedNow.has(b.id)) ?? unfinished[0] ?? { id: map.benchmarks[0].id }).id;
  const next = byId.get(nextId);
  const nextLevel = Math.min(4, after(nextId).level + 1);
  const stems = ["State", "Explain why", "Predict what would change in", "What is the weakest part of"];
  const lower = next.title.charAt(0).toLowerCase() + next.title.slice(1);

  return {
    grades,
    verdict,
    correction,
    look_at,
    next_question: {
      text: `${stems[nextLevel - 1]} ${next.category === "figure" ? next.title : lower} (mock question ${t.state.turn + 1}).`,
      benchmark_id: nextId,
      target_level: nextLevel,
      // Misbehave: point figure questions at a wrong page. The server must use the map's page.
      figure_ref: next.figure ? { page: 99, label: next.figure.label } : null,
    },
    estimated_user_level: "familiar",
    done: true,
  };
}

/**
 * @param {{ port?: number, delayMs?: number, faults?: string[], quiet?: boolean }} options
 *   faults: "prose-first" answers the first request in prose with no tool call;
 *           "reject-strict" answers 400 while tools are strict;
 *           "reject-fallbacks" answers 400 while the fallbacks parameter is sent.
 */
export async function startMock(options = {}) {
  const { port = 0, delayMs = 0, faults = [], quiet = false } = options;
  const cache = new Set();
  const stats = { requests: 0, rejected: [], cacheReads: 0, cacheWrites: 0, calls: [] };
  const pendingFaults = new Set(faults);

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = new URL(req.url, "http://mock");
    if (req.method !== "POST" || url.pathname !== "/v1/messages") {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "mock: unknown route" } }));
    }
    const reject = (message) => {
      stats.rejected.push(message);
      res.writeHead(400, { "content-type": "application/json", "request-id": "req_mock" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }));
    };

    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return reject("mock: body is not JSON");
    }
    stats.requests++;

    if (pendingFaults.has("reject-fallbacks") && body.fallbacks !== undefined) return reject("fallbacks: Extra inputs are not permitted");
    if (pendingFaults.has("reject-strict") && body.tools?.some((t) => t.strict)) return reject("tools.0.custom.strict: Extra inputs are not permitted");
    const problems = contractProblems(req, body);
    if (problems.length) return reject(`mock contract check failed: ${problems.join("; ")}`);

    // Prompt cache simulation: a breakpoint hits only if everything before it is byte-identical
    // to an earlier request, including tools, system prompt and the settings that key the cache.
    const blocks = blocksOf(body);
    const base = JSON.stringify([body.model, body.tools, body.system, body.tool_choice, body.thinking ?? null, body.output_config ?? null]);
    let read = 0;
    let write = 0;
    let seenBytes = 0;
    blocks.forEach((block, i) => {
      if (!block.cache_control) return;
      const prefix = JSON.stringify(blocks.slice(0, i + 1));
      const key = createHash("sha256").update(base).update(prefix).digest("hex");
      const tokens = Math.ceil((prefix.length - seenBytes) / 4);
      seenBytes = prefix.length;
      if (cache.has(key)) read += tokens;
      else {
        cache.add(key);
        write += tokens;
      }
    });
    stats.cacheReads += read > 0 ? 1 : 0;
    stats.cacheWrites += write > 0 ? 1 : 0;

    const texts = blocks.filter((b) => b.type === "text").map((b) => b.text);
    const turnText = texts.find((t) => t.includes("<session_state>"));
    const mapText = texts.find((t) => t.includes("<understanding_map>"));
    let content;
    if (pendingFaults.delete("prose-first")) {
      content = [{ type: "text", text: "I will think about this paper and get back to you." }];
    } else if (turnText && mapText) {
      const map = JSON.parse(mapText.match(/<understanding_map>\n?([\s\S]*?)\n?<\/understanding_map>/)[1]);
      content = [{ type: "tool_use", id: `toolu_mock_${stats.requests}`, name: "submit_turn", input: mockTurn(turnText, map) }];
    } else {
      content = [{ type: "tool_use", id: `toolu_mock_${stats.requests}`, name: "submit_understanding_map", input: MOCK_MAP }];
    }
    stats.calls.push({ kind: turnText ? "turn" : "map", cache_read: read, cache_write: write });
    if (!quiet) console.log(`[mock] ${turnText ? "turn" : "map"} request: cache_read=${read} cache_write=${write}`);

    if (delayMs) await new Promise((r) => setTimeout(r, turnText ? delayMs : delayMs * 2.5));
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": `req_mock_${stats.requests}` });
    sse(res, "message_start", {
      type: "message_start",
      message: {
        id: `msg_mock_${stats.requests}`,
        type: "message",
        role: "assistant",
        model: "mock-model",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 200, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: 1 },
      },
    });
    content.forEach((block, index) => {
      if (block.type === "text") {
        sse(res, "content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
        sse(res, "content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } });
      } else {
        sse(res, "content_block_start", { type: "content_block_start", index, content_block: { ...block, input: {} } });
        const json = JSON.stringify(block.input);
        for (let i = 0; i < json.length; i += 400) {
          sse(res, "content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json.slice(i, i + 400) } });
        }
      }
      sse(res, "content_block_stop", { type: "content_block_stop", index });
    });
    const toolUsed = content.some((b) => b.type === "tool_use");
    sse(res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: toolUsed ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 300 },
    });
    sse(res, "message_stop", { type: "message_stop" });
    res.end();
  });

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actual = server.address().port;
  return { url: `http://127.0.0.1:${actual}`, port: actual, stats, close: () => new Promise((r) => server.close(r)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mock = await startMock({ port: Number(process.argv[2] ?? 8787), delayMs: 900 });
  console.log(`Mock Anthropic API (canned responses, not a model) on ${mock.url}`);
  console.log(`Run the app against it:  ANTHROPIC_BASE_URL=${mock.url} ANTHROPIC_API_KEY=mock npm run dev`);
}
