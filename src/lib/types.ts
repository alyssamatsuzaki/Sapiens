// Shared types. Anything under "Public" is safe to send to the browser.
// Benchmark (with rubric) and Session are server-only and must never be serialized to a client.

export const CATEGORIES = [
  "question",
  "claim",
  "method",
  "figure",
  "evidence",
  "controls",
  "limits",
  "novelty",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  question: "Question",
  claim: "Claim",
  method: "Method",
  figure: "Figure",
  evidence: "Evidence",
  controls: "Controls",
  limits: "Limits",
  novelty: "Novelty",
};

/** 0 unseen, 1 recall, 2 explain, 3 apply, 4 critique */
export type Level = 0 | 1 | 2 | 3 | 4;
export const LEVEL_LABEL: Record<Level, string> = {
  0: "Unseen",
  1: "Recall",
  2: "Explain",
  3: "Apply",
  4: "Critique",
};

export type GradeStatus = "advanced" | "held" | "corrected" | "taught";
export type Verdict = "right" | "partial" | "wrong";
export type UserLevel = "novice" | "familiar" | "expert";
/** attempt: a real answer. stuck: "I don't know". ack: "I understand" style, carries no evidence. */
export type AnswerKind = "attempt" | "stuck" | "ack";
/** Hint ladder step for a stuck answer: 1st miss rephrase, 2nd miss hint, 3rd miss teach. */
export type LadderStep = "rephrase" | "hint" | "teach";
export type BenchmarkState = "locked" | "in_progress" | "needs_retest" | "passed";

export interface FigureRef {
  page: number;
  label: string;
}

/**
 * A place in the paper the reader is sent back to after a missed answer.
 * `quote` is words copied from the paper so the viewer can find and highlight them;
 * an empty quote means "this page".
 */
export interface Passage {
  page: number;
  quote: string;
}

// ---------- Server-only ----------

export interface FigureDetail {
  page: number;
  label: string;
  /** What each axis is, with units. */
  axes: string;
  /** Whether the plotted quantities were measured independently or one is derived from the other. */
  independent_measurement: string;
  /** What the figure would look like if the central claim were false. */
  if_claim_false: string;
}

export interface Benchmark {
  id: string;
  category: Category;
  title: string;
  page_refs: number[];
  /** The specific points a passing answer must contain. Never leaves the server. */
  rubric: string[];
  common_misconceptions: string[];
  required_level: Level;
  figure: FigureDetail | null;
}

export interface PendingRetest {
  reason: "corrected" | "taught";
  /** Turn number on which the correction or teaching happened. */
  sinceTurn: number;
  /** The question that was being answered when it happened. The re-test must be worded differently. */
  questionText: string;
}

export interface Progress {
  level: Level;
  seen: boolean;
  /** Consecutive "I don't know" answers on this benchmark. */
  stuck: number;
  hinted: boolean;
  taught: boolean;
  corrections: number;
  retest: PendingRetest | null;
}

export interface Question {
  text: string;
  benchmark_id: string | null;
  target_level: Level;
  figure_ref: FigureRef | null;
  /** Turn number of the agent message that asked it. The opening question is 0. */
  askedAtTurn: number;
}

export interface AppliedGrade {
  benchmark_id: string;
  status: GradeStatus;
  /** Level before this turn. */
  from_level: Level;
  /** Level after server validation. */
  new_level: Level;
  evidence_quote: string;
  /** Why the server overrode the model's grade, if it did. */
  server_note: string | null;
}

export interface TurnRecord {
  n: number;
  question: Question;
  answer: string;
  answer_kind: AnswerKind;
  ladder: LadderStep | null;
  verdict: Verdict;
  correction: string;
  /** Passages the reader was told to re-read. */
  look_at: Passage[];
  grades: AppliedGrade[];
}

// ---------- Model output (validated before use) ----------

export interface ModelGrade {
  benchmark_id: string;
  new_level: number;
  evidence_quote: string;
  status: GradeStatus;
}

export interface ModelTurn {
  grades: ModelGrade[];
  verdict: Verdict;
  correction: string;
  look_at?: Passage[];
  next_question: {
    text: string;
    benchmark_id: string;
    target_level: number;
    figure_ref: FigureRef | null;
  };
  estimated_user_level: UserLevel;
  /** Present in the schema, ignored: the server decides. */
  done: boolean;
}

// ---------- Public (client-safe) ----------

export interface PublicBenchmark {
  id: string;
  category: Category;
  /** null while the benchmark is unseen, so the map does not leak answers. */
  title: string | null;
  level: Level;
  required_level: Level;
  state: BenchmarkState;
}

export interface PublicMap {
  percent: number;
  benchmarks: PublicBenchmark[];
}

export interface PublicQuestion {
  text: string;
  benchmark_id: string | null;
  target_level: Level;
  figure_ref: FigureRef | null;
}

export interface PublicGrade {
  benchmark_id: string;
  new_level: Level;
  evidence_quote: string;
  status: GradeStatus;
}

export interface PublicTurn {
  n: number;
  answer_kind: AnswerKind;
  ladder: LadderStep | null;
  grades: PublicGrade[];
  verdict: Verdict;
  correction: string;
  /** Where to re-read after a missed answer. The viewer highlights these. */
  look_at: Passage[];
  next_question: PublicQuestion | null;
  estimated_user_level: UserLevel;
  done: boolean;
}

export interface ReportBenchmark {
  id: string;
  category: Category;
  title: string;
  level: Level;
  required_level: Level;
  met: boolean;
  needs_retest: boolean;
  corrections: number;
  hinted: boolean;
  taught: boolean;
  page_refs: number[];
}

export interface ReportCorrection {
  turn: number;
  benchmark_title: string | null;
  question: string;
  answer: string;
  verdict: Verdict;
  /** What kind of help this was: a plain correction, a hint, or a taught point. */
  kind: "correction" | "hint" | "taught";
  correction: string;
  look_at: Passage[];
}

export interface ReportWeakPoint {
  id: string;
  category: Category;
  title: string;
  why: string;
}

export interface Report {
  outcome: "understood" | "gave_up";
  paper_title: string;
  turns: number;
  percent: number;
  met: number;
  total: number;
  benchmarks: ReportBenchmark[];
  corrections: ReportCorrection[];
  weakest: ReportWeakPoint[];
}

export interface CallMeta {
  model: string;
  ms: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

export interface IngestResponse {
  session_id: string;
  paper_title: string;
  page_count: number;
  map: PublicMap;
  question: PublicQuestion;
  meta: CallMeta;
}

export interface TurnResponse {
  turn: PublicTurn | null;
  map: PublicMap;
  report: Report | null;
  meta: CallMeta | null;
}

export interface ApiError {
  error: string;
  code: string;
}
