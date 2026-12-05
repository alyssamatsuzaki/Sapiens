// The turn engine's rules. Pure functions, no I/O, so the server (not the model) is
// the authority on levels, re-tests, and when a session is done.

import type {
  AnswerKind,
  AppliedGrade,
  Benchmark,
  BenchmarkState,
  FigureRef,
  LadderStep,
  Level,
  ModelTurn,
  Passage,
  PendingRetest,
  Progress,
  Question,
  TurnRecord,
  Verdict,
} from "../types";

export type ProgressMap = Record<string, Progress>;

export function newProgress(): Progress {
  return { level: 0, seen: false, stuck: 0, hinted: false, taught: false, corrections: 0, retest: null };
}

export function initialProgress(benchmarks: Benchmark[]): ProgressMap {
  return Object.fromEntries(benchmarks.map((b) => [b.id, newProgress()]));
}

function clampLevel(n: number): Level {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(4, Math.trunc(n))) as Level;
}

// ---------- Required levels ----------

/**
 * Claim, Method and Figure benchmarks require level 3, the rest level 2.
 * The Claim benchmark and exactly one Figure benchmark require level 4.
 * The model's proposal is only used to choose which figure gets level 4.
 */
export function assignRequiredLevels(benchmarks: Benchmark[]): Benchmark[] {
  const figures = benchmarks.filter((b) => b.category === "figure");
  const keyFigure = figures.find((b) => b.required_level === 4) ?? figures[0];
  const keyClaim = benchmarks.find((b) => b.category === "claim");
  return benchmarks.map((b) => {
    let required: Level = b.category === "claim" || b.category === "method" || b.category === "figure" ? 3 : 2;
    if (b === keyClaim || b === keyFigure) required = 4;
    return { ...b, required_level: required };
  });
}

// ---------- Text matching ----------

export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function stripQuoteDecoration(s: string): string {
  return s
    .replace(/^(?:\.\.\.|…)\s*/, "")
    .replace(/\s*(?:\.\.\.|…)$/, "")
    .replace(/^["'\u2018\u2019\u201C\u201D]+/, "")
    .replace(/["'\u2018\u2019\u201C\u201D]+$/, "")
    .trim();
}

function words(s: string): string[] {
  return normalizeForMatch(s)
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

const STUCK_PHRASES = [
  "i do not know",
  "i don't know",
  "i dont know",
  "don't know",
  "dont know",
  "idk",
  "i have no idea",
  "no idea",
  "no clue",
  "i have no clue",
  "not sure",
  "i'm not sure",
  "im not sure",
  "i am not sure",
  "i'm stuck",
  "im stuck",
  "i am stuck",
  "stuck",
  "pass",
  "skip",
  "dunno",
];

// Longest phrases first so greedy matching consumes "i understand now" before "i understand".
const ACK_PHRASES = [
  "i think i understand",
  "that makes sense",
  "i understand now",
  "i understand that",
  "i understand it",
  "i understand",
  "understood",
  "makes sense",
  "thank you",
  "all clear",
  "i get it",
  "got it",
  "i see",
  "thanks",
  "alright",
  "noted",
  "clear",
  "okay",
  "yeah",
  "sure",
  "cool",
  "fine",
  "right",
  "yes",
  "yep",
  "now",
  "ok",
  "ah",
  "oh",
].sort((a, b) => b.length - a.length);

function consumedBy(phrases: string[], tokens: string[]): boolean {
  if (tokens.length === 0) return false;
  let rest = tokens.join(" ");
  let progressed = true;
  while (rest.length > 0 && progressed) {
    progressed = false;
    for (const p of phrases) {
      if (rest === p || rest.startsWith(p + " ")) {
        rest = rest.slice(p.length).trim();
        progressed = true;
        break;
      }
    }
  }
  return rest.length === 0;
}

/**
 * "I don't know" is stuck (drives the hint ladder). "I understand" and similar are
 * acknowledgements: neither can ever raise a level.
 */
export function classifyAnswer(answer: string, idk: boolean): AnswerKind {
  if (idk) return "stuck";
  const tokens = words(answer);
  if (tokens.length === 0) return /\?/.test(answer) ? "stuck" : "ack";
  if (tokens.length > 12) return "attempt";
  if (consumedBy(STUCK_PHRASES, tokens)) return "stuck";
  if (consumedBy(ACK_PHRASES, tokens)) return "ack";
  return "attempt";
}

export type EvidenceCheck = { ok: true } | { ok: false; reason: string };

/**
 * An evidence quote only counts if it is a real substring of the learner's answer
 * (ignoring case, whitespace runs and quote glyphs) and is not just the agent's
 * previous correction repeated back.
 */
export function validateEvidence(quote: string, answer: string, previousAgentText: string): EvidenceCheck {
  const q = normalizeForMatch(stripQuoteDecoration(quote));
  if (q.length < 3) return { ok: false, reason: "No evidence quote was given." };
  const a = normalizeForMatch(answer);
  if (!a.includes(q)) return { ok: false, reason: "The evidence quote is not in the answer." };
  if (q.split(" ").length >= 4 && normalizeForMatch(previousAgentText).includes(q)) {
    return { ok: false, reason: "The evidence only repeats the previous correction." };
  }
  return { ok: true };
}

// ---------- State ----------

export function benchmarkState(b: Benchmark, p: Progress): BenchmarkState {
  if (p.retest) return "needs_retest";
  if (p.level >= b.required_level) return "passed";
  if (!p.seen && p.level === 0) return "locked";
  return "in_progress";
}

/**
 * The done rule: every benchmark is at its required level and nothing that was
 * corrected or taught is still waiting for a re-test.
 */
export function isDone(benchmarks: Benchmark[], progress: ProgressMap): boolean {
  if (benchmarks.length === 0) return false;
  return benchmarks.every((b) => {
    const p = progress[b.id];
    return !!p && p.level >= b.required_level && p.retest === null;
  });
}

export function percentComplete(benchmarks: Benchmark[], progress: ProgressMap): number {
  const total = benchmarks.reduce((s, b) => s + b.required_level, 0);
  if (total === 0) return 0;
  const have = benchmarks.reduce((s, b) => s + Math.min(progress[b.id]?.level ?? 0, b.required_level), 0);
  const pct = Math.round((have / total) * 100);
  return isDone(benchmarks, progress) ? 100 : Math.min(pct, 99);
}

/**
 * A pending re-test is only cleared by a question that targets the benchmark, was
 * asked in a later agent message than the correction, and is worded differently.
 */
export function retestCleared(retest: PendingRetest, question: Question, benchmarkId: string): boolean {
  return (
    question.benchmark_id === benchmarkId &&
    question.askedAtTurn > retest.sinceTurn &&
    normalizeForMatch(question.text) !== normalizeForMatch(retest.questionText)
  );
}

// ---------- Planning (before the model call) ----------

export interface TurnPlan {
  answerKind: AnswerKind;
  /** Hint ladder step, set when the learner is stuck on a benchmark. */
  ladder: LadderStep | null;
  ladderBenchmarkId: string | null;
  /** Which miss this is (1, 2, 3...) when `ladder` is set, otherwise 0. */
  stuckCount: number;
  /** Unfinished benchmark ids, weakest first. */
  ranking: string[];
  /** A figure benchmark to ask about now, when figure questions are overdue. */
  figureDueId: string | null;
}

export function ladderStepFor(stuckCount: number): LadderStep {
  if (stuckCount <= 1) return "rephrase";
  if (stuckCount === 2) return "hint";
  return "teach";
}

/** Unfinished benchmarks, weakest first (lowest share of the required level), then map order. */
export function rankUnfinished(benchmarks: Benchmark[], progress: ProgressMap): string[] {
  return benchmarks
    .map((b, i) => ({ b, i, p: progress[b.id] }))
    .filter(({ b, p }) => p.level < b.required_level || p.retest !== null)
    .sort((x, y) => {
      const rx = Math.min(x.p.level / x.b.required_level, 1);
      const ry = Math.min(y.p.level / y.b.required_level, 1);
      return rx - ry || x.i - y.i;
    })
    .map(({ b }) => b.id);
}

/**
 * Figure questions are interleaved rather than saved for the end: once two questions
 * in a row were not about a figure and a figure benchmark is unfinished, one is due.
 */
export function figureDue(benchmarks: Benchmark[], progress: ProgressMap, recentQuestions: Question[]): string | null {
  const byId = new Map(benchmarks.map((b) => [b.id, b]));
  const lastTwo = recentQuestions.slice(-2);
  if (lastTwo.length < 2) return null;
  const askedFigure = lastTwo.some((q) => q.benchmark_id && byId.get(q.benchmark_id)?.category === "figure");
  if (askedFigure) return null;
  return rankUnfinished(benchmarks, progress).find((id) => byId.get(id)?.category === "figure") ?? null;
}

/**
 * "I don't know" answers in a row on benchmark questions, since the last time something
 * was taught. The model is told to stay on the same benchmark after a miss; if it moves
 * on anyway, the reader still gets a hint on the second miss in a row.
 */
export function stuckStreak(turns: Pick<TurnRecord, "answer_kind" | "ladder">[]): number {
  let n = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    if (t.answer_kind !== "stuck" || t.ladder === null || t.ladder === "teach") break;
    n++;
  }
  return n;
}

export function planTurn(args: {
  benchmarks: Benchmark[];
  progress: ProgressMap;
  question: Question;
  answer: string;
  idk: boolean;
  /** Questions asked so far, oldest first, ending with the one being answered. */
  recentQuestions: Question[];
  /** Completed turns, oldest first. */
  turns?: Pick<TurnRecord, "answer_kind" | "ladder">[];
}): TurnPlan {
  const { benchmarks, progress, question, answer, idk, recentQuestions, turns = [] } = args;
  const answerKind = classifyAnswer(answer, idk);
  let ladder: LadderStep | null = null;
  let ladderBenchmarkId: string | null = null;
  let stuckCount = 0;
  if (answerKind === "stuck" && question.benchmark_id && progress[question.benchmark_id]) {
    ladderBenchmarkId = question.benchmark_id;
    stuckCount = Math.max(progress[question.benchmark_id].stuck, stuckStreak(turns)) + 1;
    ladder = ladderStepFor(stuckCount);
  }
  return {
    answerKind,
    ladder,
    ladderBenchmarkId,
    stuckCount,
    ranking: rankUnfinished(benchmarks, progress),
    figureDueId: figureDue(benchmarks, progress, recentQuestions),
  };
}

// ---------- Applying a turn (after the model call) ----------

const CITES = /(?:\bpp?\.|\bpages?|\bfig(?:ure|s)?\.?|\btables?|\bsections?|\bsec\.|\beq(?:uation|n)?s?\.?|\bappendix|§)\s*\(?[0-9A-Z]/i;

/**
 * Every correction of a missed answer must point into the paper. If the model's text
 * has no page, figure, table, section or equation reference, add the benchmark's page.
 */
export function ensureCitation(correction: string, benchmark: Pick<Benchmark, "page_refs" | "figure"> | null): string {
  const text = correction.trim();
  if (CITES.test(text) || !benchmark) return text;
  if (benchmark.figure) return `${text} (See ${benchmark.figure.label}, page ${benchmark.figure.page}.)`;
  if (benchmark.page_refs.length === 0) return text;
  return `${text} (See page ${benchmark.page_refs[0]}.)`;
}

export interface TurnOutcome {
  progress: ProgressMap;
  grades: AppliedGrade[];
  verdict: Verdict;
  nextQuestion: Question | null;
  done: boolean;
}

export const MAX_PASSAGES = 3;

/**
 * Where to send the reader after a missed answer. The model proposes passages (words
 * copied from the paper, with a page); the server decides whether any may be shown:
 * only after a real attempt that was not right, or with a hint or a taught point. A
 * right answer, a first "I don't know" and "I understand" get none, since pointing at
 * the text would be a hint. If the model named nothing usable, fall back to the pages
 * of the benchmark that was asked about, so a wrong answer always comes with a place to look.
 */
export function sanitizePassages(args: {
  raw: { page: number; quote: string }[] | undefined;
  plan: Pick<TurnPlan, "answerKind" | "ladder">;
  verdict: Verdict;
  benchmark: Pick<Benchmark, "page_refs" | "figure"> | null;
  pageCount: number;
}): Passage[] {
  const { raw, plan, verdict, benchmark, pageCount } = args;
  const allowed = (plan.answerKind === "attempt" && verdict !== "right") || plan.ladder === "hint" || plan.ladder === "teach";
  if (!allowed) return [];

  const out: Passage[] = [];
  for (const item of raw ?? []) {
    const page = Math.trunc(item.page);
    const quote = item.quote
      .replace(/\s+/g, " ")
      .replace(/^[\s"'\u2018\u2019\u201C\u201D.\u2026]+|[\s"'\u2018\u2019\u201C\u201D\u2026]+$/g, "")
      .slice(0, 400);
    if (!(page >= 1 && page <= pageCount)) continue;
    // Too short to find reliably in the page text.
    if (quote.split(" ").length < 3) continue;
    if (out.some((x) => x.page === page && x.quote === quote)) continue;
    out.push({ page, quote });
    if (out.length === MAX_PASSAGES) break;
  }
  if (out.length > 0 || !benchmark) return out;

  const pages = benchmark.figure ? [benchmark.figure.page] : benchmark.page_refs.slice(0, 2);
  return pages.filter((p) => p >= 1 && p <= pageCount).map((page) => ({ page, quote: "" }));
}

function markTaught(p: Progress, turnNumber: number, questionText: string) {
  p.taught = true;
  p.stuck = 0;
  p.retest = { reason: "taught", sinceTurn: turnNumber, questionText };
}

export function sanitizeQuestion(
  raw: ModelTurn["next_question"],
  benchmarks: Benchmark[],
  pageCount: number,
  askedAtTurn: number,
): Question {
  const benchmark = benchmarks.find((b) => b.id === raw.benchmark_id) ?? null;
  let figure_ref: FigureRef | null = null;
  if (benchmark?.figure) {
    // A figure benchmark always points at its own figure, whatever the model sent.
    figure_ref = { page: benchmark.figure.page, label: benchmark.figure.label };
  } else if (raw.figure_ref && raw.figure_ref.label.trim()) {
    const page = Math.trunc(raw.figure_ref.page);
    if (page >= 1 && page <= pageCount) figure_ref = { page, label: raw.figure_ref.label.trim() };
  }
  return {
    text: raw.text.trim(),
    benchmark_id: benchmark?.id ?? null,
    target_level: Math.max(1, clampLevel(raw.target_level)) as Level,
    figure_ref,
    askedAtTurn,
  };
}

export function applyTurn(args: {
  benchmarks: Benchmark[];
  progress: ProgressMap;
  /** 1-based number of the answer being processed. */
  turnNumber: number;
  /** The question the learner just answered. */
  question: Question;
  answer: string;
  plan: TurnPlan;
  /** Correction text of the previous agent message, for the restatement check. */
  previousAgentText: string;
  model: ModelTurn;
  pageCount: number;
}): TurnOutcome {
  const { benchmarks, turnNumber, question, answer, plan, previousAgentText, model, pageCount } = args;
  const progress: ProgressMap = structuredClone(args.progress);
  const grades: AppliedGrade[] = [];
  const graded = new Set<string>();
  const isAttempt = plan.answerKind === "attempt";

  if (question.benchmark_id && progress[question.benchmark_id]) progress[question.benchmark_id].seen = true;

  for (const g of model.grades) {
    const p = progress[g.benchmark_id];
    if (!p || graded.has(g.benchmark_id)) continue;
    graded.add(g.benchmark_id);
    const from = p.level;
    let status = g.status;
    let level: Level = from;
    let note: string | null = null;

    if (!isAttempt && (status === "advanced" || status === "corrected")) {
      // "I understand" and "I don't know" carry no evidence, right or wrong.
      status = "held";
      note = "Not an attempt, so nothing can change.";
    }

    if (status === "advanced") {
      const check = validateEvidence(g.evidence_quote, answer, previousAgentText);
      if (!check.ok) {
        status = "held";
        note = check.reason;
      } else if (p.retest && !retestCleared(p.retest, question, g.benchmark_id)) {
        status = "held";
        note = "Waiting for a re-test with a new question.";
      } else {
        p.retest = null;
        p.stuck = 0;
        const requested = clampLevel(g.new_level);
        if (requested > from) level = Math.min(from + 1, 4) as Level;
        if (requested > from + 1) note = "Capped at one level per turn.";
      }
    } else if (status === "corrected") {
      p.corrections += 1;
      p.retest = {
        reason: p.retest?.reason === "taught" ? "taught" : "corrected",
        sinceTurn: turnNumber,
        questionText: question.text,
      };
    } else if (status === "taught") {
      markTaught(p, turnNumber, question.text);
    }

    p.level = level;
    p.seen = true;
    grades.push({
      benchmark_id: g.benchmark_id,
      status,
      from_level: from,
      new_level: level,
      evidence_quote: status === "advanced" ? stripQuoteDecoration(g.evidence_quote) : "",
      server_note: note,
    });
  }

  const upsert = (id: string, status: "corrected" | "taught", note: string) => {
    const p = progress[id];
    const existing = grades.find((x) => x.benchmark_id === id);
    if (existing) {
      // A benchmark that was corrected or taught this turn cannot also rise this turn.
      p.level = existing.from_level;
      existing.status = status;
      existing.new_level = existing.from_level;
      existing.evidence_quote = "";
      existing.server_note = note;
    } else {
      grades.push({ benchmark_id: id, status, from_level: p.level, new_level: p.level, evidence_quote: "", server_note: note });
    }
  };

  // Hint ladder for a stuck answer on a benchmark.
  if (plan.ladder && plan.ladderBenchmarkId && progress[plan.ladderBenchmarkId]) {
    const p = progress[plan.ladderBenchmarkId];
    p.seen = true;
    p.stuck = Math.max(p.stuck + 1, plan.stuckCount);
    if (plan.ladder === "hint") p.hinted = true;
    if (plan.ladder === "teach") {
      const already = grades.find((x) => x.benchmark_id === plan.ladderBenchmarkId)?.status === "taught";
      if (!already) {
        markTaught(p, turnNumber, question.text);
        upsert(plan.ladderBenchmarkId, "taught", "Taught after three misses. Needs a re-test.");
      }
    }
  }

  // A wrong attempt on a targeted benchmark is always a correction, even if the model forgot to say so.
  const verdict: Verdict = isAttempt ? model.verdict : "wrong";
  if (isAttempt && verdict === "wrong" && question.benchmark_id && progress[question.benchmark_id]) {
    const id = question.benchmark_id;
    const g = grades.find((x) => x.benchmark_id === id);
    if (!g || (g.status !== "corrected" && g.status !== "taught")) {
      const p = progress[id];
      p.corrections += 1;
      p.retest = {
        reason: p.retest?.reason === "taught" ? "taught" : "corrected",
        sinceTurn: turnNumber,
        questionText: question.text,
      };
      upsert(id, "corrected", "Wrong answer on this benchmark. Needs a re-test.");
    }
  }

  const done = isDone(benchmarks, progress);
  const nextQuestion = done ? null : sanitizeQuestion(model.next_question, benchmarks, pageCount, turnNumber);
  if (nextQuestion?.benchmark_id) progress[nextQuestion.benchmark_id].seen = true;
  return { progress, grades, verdict, nextQuestion, done };
}
