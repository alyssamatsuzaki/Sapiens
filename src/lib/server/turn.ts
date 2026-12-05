// One turn: plan (server), grade and ask (model), validate and apply (server).

import { MAX_ANSWER_CHARS } from "../constants";
import { toPublicGrades, toPublicMap, toPublicQuestion } from "../engine/public";
import { buildReport } from "../engine/report";
import { applyTurn, ensureCitation, planTurn, sanitizePassages } from "../engine/rules";
import type { TurnResponse } from "../types";
import { cachedText, callTool, pdfBlock, text } from "./anthropic";
import { ProberError } from "./errors";
import { TURN_TOOL, buildTurnBlock } from "./prompts";
import { TurnSchema } from "./schemas";
import { getSession, readPdfBase64, type Session } from "./sessions";

function finalResponse(session: Session): TurnResponse {
  return {
    turn: null,
    map: toPublicMap(session.benchmarks, session.progress, true),
    report: buildReport({
      paperTitle: session.paperTitle,
      benchmarks: session.benchmarks,
      progress: session.progress,
      turns: session.turns,
      gaveUp: session.gaveUp,
    }),
    meta: null,
  };
}

export async function runTurn(input: {
  sessionId: string;
  answer?: string;
  idk?: boolean;
  giveUp?: boolean;
}): Promise<TurnResponse> {
  const session = getSession(input.sessionId);

  if (session.done || session.gaveUp) return finalResponse(session);
  if (input.giveUp) {
    if (session.busy) throw new ProberError("busy", "Still grading your last answer. Give up again in a moment.", 409);
    session.gaveUp = true;
    return finalResponse(session);
  }

  const idk = input.idk === true;
  const answer = (input.answer ?? "").trim();
  if (!idk && answer.length === 0) throw new ProberError("empty_answer", "Type an answer, or press \"I don't know\".", 400);
  if (answer.length > MAX_ANSWER_CHARS) {
    throw new ProberError("answer_too_long", `Keep answers under ${MAX_ANSWER_CHARS} characters.`, 400);
  }
  const question = session.currentQuestion;
  if (!question) throw new ProberError("no_question", "There is no open question in this session.", 409);
  if (session.busy) throw new ProberError("busy", "Still grading your previous answer.", 409);

  session.busy = true;
  try {
    const turnNumber = session.turns.length + 1;
    const recentQuestions = [...session.turns.map((t) => t.question), question];
    const plan = planTurn({
      benchmarks: session.benchmarks,
      progress: session.progress,
      question,
      answer,
      idk,
      recentQuestions,
      turns: session.turns,
    });

    const turnBlock = buildTurnBlock({
      benchmarks: session.benchmarks,
      progress: session.progress,
      turns: session.turns,
      turnNumber,
      question,
      answer,
      plan,
      userLevel: session.userLevel,
    });

    // Cached prefix: PDF (breakpoint 1), then the map (breakpoint 2). Only the turn block changes.
    const { data: model, meta } = await callTool({
      toolName: TURN_TOOL,
      content: [pdfBlock(await readPdfBase64(session)), cachedText(session.mapBlock), text(turnBlock)],
      maxTokens: 12000,
      schema: TurnSchema,
    });

    const outcome = applyTurn({
      benchmarks: session.benchmarks,
      progress: session.progress,
      turnNumber,
      question,
      answer,
      plan,
      previousAgentText: session.turns.at(-1)?.correction ?? "",
      model,
      pageCount: session.pageCount,
    });

    // A missed answer is always corrected with a pointer into the paper.
    const target = session.benchmarks.find((b) => b.id === question.benchmark_id) ?? null;
    const correction =
      plan.answerKind === "attempt" && outcome.verdict !== "right"
        ? ensureCitation(model.correction, target)
        : model.correction.trim();

    // ...and with the passages to re-read, which the viewer highlights.
    const lookAt = sanitizePassages({
      raw: model.look_at,
      plan,
      verdict: outcome.verdict,
      benchmark: target,
      pageCount: session.pageCount,
    });

    session.progress = outcome.progress;
    session.userLevel = model.estimated_user_level;
    session.turns.push({
      n: turnNumber,
      question,
      answer: idk && !answer ? "I don't know" : answer,
      answer_kind: plan.answerKind,
      ladder: plan.ladder,
      verdict: outcome.verdict,
      correction,
      look_at: lookAt,
      grades: outcome.grades,
    });
    session.currentQuestion = outcome.nextQuestion;
    session.done = outcome.done;

    return {
      turn: {
        n: turnNumber,
        answer_kind: plan.answerKind,
        ladder: plan.ladder,
        grades: toPublicGrades(outcome.grades),
        verdict: outcome.verdict,
        correction,
        look_at: lookAt.map((x) => ({ page: x.page, quote: x.quote })),
        next_question: outcome.nextQuestion ? toPublicQuestion(outcome.nextQuestion) : null,
        estimated_user_level: model.estimated_user_level,
        done: outcome.done,
      },
      map: toPublicMap(session.benchmarks, session.progress, outcome.done),
      report: outcome.done ? finalResponse(session).report : null,
      meta,
    };
  } finally {
    session.busy = false;
  }
}
