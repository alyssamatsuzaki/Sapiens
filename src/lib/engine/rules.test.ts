import { describe, expect, it } from "vitest";
import type { Benchmark, Category, Level, ModelTurn, Question } from "../types";
import { toPublicGrades, toPublicMap, toPublicQuestion } from "./public";
import { buildReport, formatReportText } from "./report";
import {
  applyTurn,
  assignRequiredLevels,
  benchmarkState,
  classifyAnswer,
  figureDue,
  initialProgress,
  isDone,
  ladderStepFor,
  ensureCitation,
  planTurn,
  sanitizePassages,
  stuckStreak,
  rankUnfinished,
  validateEvidence,
  type ProgressMap,
} from "./rules";

function bench(id: string, category: Category, required: Level, withFigure = false): Benchmark {
  return {
    id,
    category,
    title: `Title of ${id}`,
    page_refs: [1],
    rubric: [`SECRET-RUBRIC-${id}`],
    common_misconceptions: [`SECRET-MISCONCEPTION-${id}`],
    required_level: required,
    figure: withFigure
      ? { page: 3, label: "Figure 2", axes: "SECRET-AXES", independent_measurement: "SECRET-INDEP", if_claim_false: "SECRET-FALSE" }
      : null,
  };
}

const BENCHMARKS: Benchmark[] = [
  bench("b1", "question", 2),
  bench("b2", "claim", 4),
  bench("b3", "method", 3),
  bench("b4", "figure", 3, true),
];

function q(benchmark_id: string | null, askedAtTurn: number, text = `Question at turn ${askedAtTurn}?`): Question {
  return { text, benchmark_id, target_level: 1, figure_ref: null, askedAtTurn };
}

function model(partial: Partial<ModelTurn> = {}): ModelTurn {
  return {
    grades: [],
    verdict: "right",
    correction: "Correct, see page 2.",
    next_question: { text: "What is on the x-axis of Figure 2?", benchmark_id: "b4", target_level: 1, figure_ref: null },
    estimated_user_level: "familiar",
    done: false,
    ...partial,
  };
}

/** Run one turn through plan + apply, the same way the server does. */
function turn(args: {
  progress: ProgressMap;
  n: number;
  question: Question;
  answer: string;
  idk?: boolean;
  out: Partial<ModelTurn>;
  previousAgentText?: string;
  benchmarks?: Benchmark[];
  turns?: Parameters<typeof stuckStreak>[0];
}) {
  const benchmarks = args.benchmarks ?? BENCHMARKS;
  const plan = planTurn({
    benchmarks,
    progress: args.progress,
    question: args.question,
    answer: args.answer,
    idk: args.idk ?? false,
    recentQuestions: [args.question],
    turns: args.turns,
  });
  const outcome = applyTurn({
    benchmarks,
    progress: args.progress,
    turnNumber: args.n,
    question: args.question,
    answer: args.answer,
    plan,
    previousAgentText: args.previousAgentText ?? "",
    model: model(args.out),
    pageCount: 10,
  });
  return { plan, ...outcome };
}

const ANSWER = "The detector measures strain, and the signal peaks when the two masses merge.";

describe("done rule", () => {
  it("is false while any benchmark is below its required level", () => {
    const progress = initialProgress(BENCHMARKS);
    expect(isDone(BENCHMARKS, progress)).toBe(false);
    for (const b of BENCHMARKS) progress[b.id].level = b.required_level;
    progress.b2.level = 3; // claim requires 4
    expect(isDone(BENCHMARKS, progress)).toBe(false);
  });

  it("is true only when every benchmark meets its required level", () => {
    const progress = initialProgress(BENCHMARKS);
    for (const b of BENCHMARKS) progress[b.id].level = b.required_level;
    expect(isDone(BENCHMARKS, progress)).toBe(true);
  });

  it("is false while a corrected or taught benchmark is waiting for a re-test", () => {
    const progress = initialProgress(BENCHMARKS);
    for (const b of BENCHMARKS) progress[b.id].level = 4;
    progress.b3.retest = { reason: "corrected", sinceTurn: 5, questionText: "x" };
    expect(isDone(BENCHMARKS, progress)).toBe(false);
    progress.b3.retest = { reason: "taught", sinceTurn: 5, questionText: "x" };
    expect(isDone(BENCHMARKS, progress)).toBe(false);
    progress.b3.retest = null;
    expect(isDone(BENCHMARKS, progress)).toBe(true);
  });

  it("is never true for an empty map", () => {
    expect(isDone([], {})).toBe(false);
  });

  it("ignores the model's own done flag", () => {
    const r = turn({
      progress: initialProgress(BENCHMARKS),
      n: 1,
      question: q(null, 0),
      answer: ANSWER,
      out: { done: true, grades: [{ benchmark_id: "b1", new_level: 1, evidence_quote: "measures strain", status: "advanced" }] },
    });
    expect(r.done).toBe(false);
    expect(r.nextQuestion).not.toBeNull();
  });

  it("ends the session and drops the next question on the turn that completes the map", () => {
    const progress = initialProgress(BENCHMARKS);
    for (const b of BENCHMARKS) progress[b.id].level = b.required_level;
    progress.b3.level = 2;
    const r = turn({
      progress,
      n: 9,
      question: q("b3", 8),
      answer: ANSWER,
      out: { grades: [{ benchmark_id: "b3", new_level: 3, evidence_quote: "signal peaks when the two masses merge", status: "advanced" }] },
    });
    expect(r.done).toBe(true);
    expect(r.nextQuestion).toBeNull();
  });
});

describe("one level per turn", () => {
  it("caps a jump of several levels at +1", () => {
    const r = turn({
      progress: initialProgress(BENCHMARKS),
      n: 1,
      question: q("b2", 0),
      answer: ANSWER,
      out: { grades: [{ benchmark_id: "b2", new_level: 4, evidence_quote: "measures strain", status: "advanced" }] },
    });
    expect(r.progress.b2.level).toBe(1);
    expect(r.grades[0].new_level).toBe(1);
    expect(r.grades[0].server_note).toMatch(/one level/i);
  });

  it("raises several benchmarks in one turn, each by at most one", () => {
    const r = turn({
      progress: initialProgress(BENCHMARKS),
      n: 1,
      question: q(null, 0),
      answer: ANSWER,
      out: {
        grades: [
          { benchmark_id: "b1", new_level: 2, evidence_quote: "measures strain", status: "advanced" },
          { benchmark_id: "b3", new_level: 1, evidence_quote: "two masses merge", status: "advanced" },
        ],
      },
    });
    expect(r.progress.b1.level).toBe(1);
    expect(r.progress.b3.level).toBe(1);
  });

  it("counts a duplicate grade for the same benchmark only once", () => {
    const g = { benchmark_id: "b1", new_level: 1, evidence_quote: "measures strain", status: "advanced" as const };
    const r = turn({ progress: initialProgress(BENCHMARKS), n: 1, question: q("b1", 0), answer: ANSWER, out: { grades: [g, { ...g, new_level: 2 }] } });
    expect(r.progress.b1.level).toBe(1);
    expect(r.grades).toHaveLength(1);
  });

  it("never goes past level 4 and ignores unknown benchmark ids", () => {
    const progress = initialProgress(BENCHMARKS);
    progress.b2.level = 4;
    const r = turn({
      progress,
      n: 3,
      question: q("b2", 2),
      answer: ANSWER,
      out: {
        grades: [
          { benchmark_id: "b2", new_level: 9, evidence_quote: "measures strain", status: "advanced" },
          { benchmark_id: "nope", new_level: 1, evidence_quote: "measures strain", status: "advanced" },
        ],
      },
    });
    expect(r.progress.b2.level).toBe(4);
    expect(r.grades).toHaveLength(1);
  });
});

describe("evidence must be a real substring of the answer", () => {
  it("accepts a verbatim quote, tolerant of case, spacing and quote glyphs", () => {
    expect(validateEvidence("measures strain", ANSWER, "").ok).toBe(true);
    expect(validateEvidence("  The Detector   measures STRAIN ", ANSWER, "").ok).toBe(true);
    expect(validateEvidence("“don’t scale”", "the errors don't scale with distance", "").ok).toBe(true);
  });

  it("rejects a fabricated or paraphrased quote and leaves the level unchanged", () => {
    expect(validateEvidence("measures displacement", ANSWER, "").ok).toBe(false);
    const r = turn({
      progress: initialProgress(BENCHMARKS),
      n: 1,
      question: q("b1", 0),
      answer: ANSWER,
      out: { grades: [{ benchmark_id: "b1", new_level: 1, evidence_quote: "the interferometer arm length changes", status: "advanced" }] },
    });
    expect(r.progress.b1.level).toBe(0);
    expect(r.grades[0].status).toBe("held");
    expect(r.grades[0].server_note).toMatch(/not in the answer/i);
  });

  it("rejects an empty quote", () => {
    expect(validateEvidence("", ANSWER, "").ok).toBe(false);
    expect(validateEvidence("  ", ANSWER, "").ok).toBe(false);
  });

  it("rejects a quote spliced with an ellipsis", () => {
    expect(validateEvidence("The detector ... two masses merge", ANSWER, "").ok).toBe(false);
  });

  it("rejects a restatement of the agent's previous correction", () => {
    const correction = "The y-axis is strain in units of 10^-21, not displacement in metres. See Figure 1, page 2.";
    const parroted = "The y-axis is strain in units of 10^-21, not displacement in metres.";
    expect(validateEvidence("the y-axis is strain in units of 10^-21", parroted, correction).ok).toBe(false);
    const r = turn({
      progress: initialProgress(BENCHMARKS),
      n: 2,
      question: q("b1", 1),
      answer: parroted,
      previousAgentText: correction,
      out: { grades: [{ benchmark_id: "b1", new_level: 1, evidence_quote: "the y-axis is strain in units of 10^-21", status: "advanced" }] },
    });
    expect(r.progress.b1.level).toBe(0);
  });
});

describe("re-test requirement", () => {
  const corrected = () =>
    turn({
      progress: (() => {
        const p = initialProgress(BENCHMARKS);
        p.b3.level = 2;
        return p;
      })(),
      n: 4,
      question: q("b3", 3, "How was the detector calibrated?"),
      answer: "They calibrated it by guessing the mirror positions.",
      out: {
        verdict: "wrong",
        correction: "No. Calibration used photon pressure from a modulated laser, page 4.",
        grades: [{ benchmark_id: "b3", new_level: 2, evidence_quote: "", status: "corrected" }],
        next_question: { text: "Same benchmark again?", benchmark_id: "b3", target_level: 2, figure_ref: null },
      },
    });

  it("marks a corrected benchmark as needing a re-test", () => {
    const r = corrected();
    expect(r.progress.b3.retest).toMatchObject({ reason: "corrected", sinceTurn: 4 });
    expect(r.progress.b3.corrections).toBe(1);
    expect(benchmarkState(BENCHMARKS[2], r.progress.b3)).toBe("needs_retest");
  });

  it("treats a wrong verdict on the targeted benchmark as a correction even if the model omits the grade", () => {
    const r = turn({
      progress: initialProgress(BENCHMARKS),
      n: 2,
      question: q("b1", 1),
      answer: "It asks whether cats can fly.",
      out: { verdict: "wrong", grades: [] },
    });
    expect(r.progress.b1.retest?.reason).toBe("corrected");
    expect(r.grades.find((g) => g.benchmark_id === "b1")?.status).toBe("corrected");
  });

  it("cannot be cleared by the question asked in the same message as the correction", () => {
    const first = corrected();
    const r = turn({
      progress: first.progress,
      n: 5,
      question: first.nextQuestion!, // asked at turn 4, same message as the correction
      answer: ANSWER,
      out: { grades: [{ benchmark_id: "b3", new_level: 3, evidence_quote: "measures strain", status: "advanced" }] },
    });
    expect(r.progress.b3.retest).not.toBeNull();
    expect(r.progress.b3.level).toBe(2);
    expect(r.grades[0].status).toBe("held");
  });

  it("cannot be cleared by the same wording or by a question about another benchmark", () => {
    const first = corrected();
    const sameWording = turn({
      progress: first.progress,
      n: 7,
      question: q("b3", 6, "How was the detector calibrated?"),
      answer: ANSWER,
      out: { grades: [{ benchmark_id: "b3", new_level: 3, evidence_quote: "measures strain", status: "advanced" }] },
    });
    expect(sameWording.progress.b3.retest).not.toBeNull();
    const otherTarget = turn({
      progress: first.progress,
      n: 7,
      question: q("b1", 6),
      answer: ANSWER,
      out: { grades: [{ benchmark_id: "b3", new_level: 3, evidence_quote: "measures strain", status: "advanced" }] },
    });
    expect(otherTarget.progress.b3.retest).not.toBeNull();
    expect(otherTarget.progress.b3.level).toBe(2);
  });

  it("is cleared by a later, differently worded question on the same benchmark", () => {
    const first = corrected();
    const r = turn({
      progress: first.progress,
      n: 7,
      question: q("b3", 6, "If the calibration laser were mis-set by 10 percent, what would change?"),
      answer: ANSWER,
      out: { grades: [{ benchmark_id: "b3", new_level: 3, evidence_quote: "measures strain", status: "advanced" }] },
    });
    expect(r.progress.b3.retest).toBeNull();
    expect(r.progress.b3.level).toBe(3);
    expect(benchmarkState(BENCHMARKS[2], r.progress.b3)).toBe("passed");
  });

  it("blocks done until the re-test is passed, even at the required level", () => {
    const progress = initialProgress(BENCHMARKS);
    for (const b of BENCHMARKS) progress[b.id].level = b.required_level;
    const r = turn({
      progress,
      n: 12,
      question: q("b1", 11),
      answer: "The paper is about ocean tides.",
      out: { verdict: "wrong", grades: [{ benchmark_id: "b1", new_level: 2, evidence_quote: "", status: "corrected" }] },
    });
    expect(r.progress.b1.level).toBe(2); // levels never drop
    expect(r.done).toBe(false);
  });
});

describe("non-answers and the hint ladder", () => {
  it("classifies acknowledgements, stuck answers and real attempts", () => {
    for (const a of ["I understand", "i understand.", "Ok, got it", "ah I see, that makes sense, thanks!", "Understood", "yes"]) {
      expect(classifyAnswer(a, false), a).toBe("ack");
    }
    for (const a of ["I don't know", "idk", "No idea.", "not sure", "?", "I'm stuck"]) {
      expect(classifyAnswer(a, false), a).toBe("stuck");
    }
    expect(classifyAnswer("", true)).toBe("stuck");
    for (const a of ["I understand that the y-axis is strain", ANSWER, "Not sure, but maybe the laser power drifts"]) {
      expect(classifyAnswer(a, false), a).toBe("attempt");
    }
  });

  it('"I understand" raises no level, whatever the model says', () => {
    const r = turn({
      progress: initialProgress(BENCHMARKS),
      n: 2,
      question: q("b1", 1),
      answer: "I understand",
      out: {
        verdict: "right",
        grades: [
          { benchmark_id: "b1", new_level: 1, evidence_quote: "I understand", status: "advanced" },
          { benchmark_id: "b2", new_level: 1, evidence_quote: "I understand", status: "advanced" },
        ],
      },
    });
    expect(Object.values(r.progress).every((p) => p.level === 0)).toBe(true);
    expect(r.verdict).toBe("wrong");
    expect(r.plan.answerKind).toBe("ack");
    expect(r.plan.ladder).toBeNull();
    expect(r.progress.b1.retest).toBeNull(); // an acknowledgement is not a wrong answer either
  });

  it("steps rephrase, hint, teach on consecutive misses on one benchmark", () => {
    expect([1, 2, 3, 4].map(ladderStepFor)).toEqual(["rephrase", "hint", "teach", "teach"]);
    let progress = initialProgress(BENCHMARKS);
    const steps: (string | null)[] = [];
    for (let n = 1; n <= 3; n++) {
      const r = turn({ progress, n, question: q("b3", n - 1), answer: "I don't know", idk: true, out: { grades: [] } });
      steps.push(r.plan.ladder);
      progress = r.progress;
      if (n === 2) {
        expect(progress.b3.hinted).toBe(true);
        expect(progress.b3.taught).toBe(false);
      }
    }
    expect(steps).toEqual(["rephrase", "hint", "teach"]);
    expect(progress.b3.taught).toBe(true);
    expect(progress.b3.retest).toMatchObject({ reason: "taught", sinceTurn: 3 });
    expect(progress.b3.stuck).toBe(0);
  });

  it("gives the hint on the second miss in a row even if the question moved to another benchmark", () => {
    const first = turn({ progress: initialProgress(BENCHMARKS), n: 4, question: q("b3", 3), answer: "", idk: true, out: { grades: [] } });
    expect(first.plan.ladder).toBe("rephrase");
    const history = [{ answer_kind: first.plan.answerKind, ladder: first.plan.ladder }];
    const second = turn({ progress: first.progress, n: 5, question: q("b1", 4), answer: "idk", out: { grades: [] }, turns: history });
    expect(second.plan.ladder).toBe("hint");
    expect(second.plan.ladderBenchmarkId).toBe("b1");
    expect(second.progress.b1.hinted).toBe(true);
    expect(second.progress.b1.stuck).toBe(2);
  });

  it("restarts the ladder after a real attempt and after something was taught", () => {
    expect(stuckStreak([])).toBe(0);
    expect(stuckStreak([{ answer_kind: "stuck", ladder: "rephrase" }, { answer_kind: "stuck", ladder: "hint" }])).toBe(2);
    expect(stuckStreak([{ answer_kind: "stuck", ladder: "rephrase" }, { answer_kind: "attempt", ladder: null }])).toBe(0);
    expect(stuckStreak([{ answer_kind: "stuck", ladder: "hint" }, { answer_kind: "stuck", ladder: "teach" }])).toBe(0);
    // A miss on the untargeted opening question does not count towards a benchmark's ladder.
    expect(stuckStreak([{ answer_kind: "stuck", ladder: null }])).toBe(0);
  });

  it("gives no ladder step when the stuck answer is to the untargeted opening question", () => {
    const r = turn({ progress: initialProgress(BENCHMARKS), n: 1, question: q(null, 0), answer: "", idk: true, out: { grades: [] } });
    expect(r.plan.ladder).toBeNull();
    expect(r.plan.answerKind).toBe("stuck");
  });

  it("a taught benchmark cannot pass on the same turn", () => {
    const progress = initialProgress(BENCHMARKS);
    progress.b3.level = 2; // one short of required 3
    progress.b3.stuck = 2;
    const r = turn({
      progress,
      n: 6,
      question: q("b3", 5),
      answer: "I don't know",
      idk: true,
      out: { grades: [{ benchmark_id: "b3", new_level: 3, evidence_quote: "I don't know", status: "advanced" }] },
    });
    expect(r.plan.ladder).toBe("teach");
    expect(r.progress.b3.level).toBe(2);
    expect(benchmarkState(BENCHMARKS[2], r.progress.b3)).toBe("needs_retest");
    expect(r.grades.find((g) => g.benchmark_id === "b3")?.status).toBe("taught");
  });

  it("honours a model-initiated teach and still requires a later re-test", () => {
    const progress = initialProgress(BENCHMARKS);
    progress.b1.level = 1;
    const taught = turn({
      progress,
      n: 3,
      question: q("b1", 2, "Why does the question matter?"),
      answer: "Because it is interesting, I guess, nothing more.",
      out: { verdict: "wrong", grades: [{ benchmark_id: "b1", new_level: 2, evidence_quote: "Because it is interesting", status: "taught" }] },
    });
    expect(taught.progress.b1.level).toBe(1);
    expect(taught.progress.b1.retest?.reason).toBe("taught");
    const retest = turn({
      progress: taught.progress,
      n: 5,
      question: q("b1", 4, "What would we lose if nobody had asked this?"),
      answer: ANSWER,
      out: { grades: [{ benchmark_id: "b1", new_level: 2, evidence_quote: "measures strain", status: "advanced" }] },
    });
    expect(retest.progress.b1.level).toBe(2);
    expect(retest.progress.b1.retest).toBeNull();
  });
});

describe("corrections cite the paper", () => {
  const plain = { page_refs: [4, 5], figure: null };
  it("leaves a correction alone when it already points into the paper", () => {
    for (const text of [
      "No. The strain peaks at merger (p. 4).",
      "Not quite: see Figure 2.",
      "Look again at page 7.",
      "Table 1 lists the masses.",
      "Section 3 explains the filter.",
      "Eq. 5 gives the rate.",
    ]) {
      expect(ensureCitation(text, plain), text).toBe(text);
    }
  });
  it("adds the benchmark's page when the model forgot to cite one", () => {
    expect(ensureCitation("No. The strain peaks at merger.", plain)).toBe("No. The strain peaks at merger. (See page 4.)");
    expect(ensureCitation("No.", { page_refs: [2], figure: { page: 6, label: "Figure 3", axes: "", independent_measurement: "", if_claim_false: "" } })).toBe(
      "No. (See Figure 3, page 6.)",
    );
  });
  it("cannot invent a reference when there is nothing to point at", () => {
    expect(ensureCitation("No.", null)).toBe("No.");
    expect(ensureCitation("No.", { page_refs: [], figure: null })).toBe("No.");
  });
});

describe("passages to re-read after a missed answer", () => {
  const attempt = { answerKind: "attempt", ladder: null } as const;
  const target = { page_refs: [4, 5, 6], figure: null };
  const raw = [
    { page: 4, quote: "  \u201CThe strain peaks when the two masses merge.\u201D " },
    { page: 99, quote: "a passage on a page the paper does not have" },
    { page: 5, quote: "too short" },
    { page: 4, quote: "The strain peaks when the two masses merge." },
  ];

  it("sends the reader to the quoted text when the answer was wrong or partly right", () => {
    for (const verdict of ["wrong", "partial"] as const) {
      // Quote marks and stray spaces are trimmed, and the repeated passage is listed once.
      expect(sanitizePassages({ raw, plan: attempt, verdict, benchmark: target, pageCount: 10 })).toEqual([
        { page: 4, quote: "The strain peaks when the two masses merge." },
      ]);
    }
  });

  it("drops pages outside the PDF, quotes too short to find, and anything past three", () => {
    const many = [2, 3, 4, 5, 6].map((page) => ({ page, quote: "five words of running text" }));
    const out = sanitizePassages({ raw: many, plan: attempt, verdict: "wrong", benchmark: target, pageCount: 4 });
    expect(out.map((x) => x.page)).toEqual([2, 3, 4]);
    expect(sanitizePassages({ raw: many, plan: attempt, verdict: "wrong", benchmark: null, pageCount: 10 })).toHaveLength(3);
  });

  it("shows nothing after a right answer, a first miss or an acknowledgement, whatever the model sent", () => {
    expect(sanitizePassages({ raw, plan: attempt, verdict: "right", benchmark: target, pageCount: 10 })).toEqual([]);
    expect(sanitizePassages({ raw, plan: { answerKind: "stuck", ladder: "rephrase" }, verdict: "wrong", benchmark: target, pageCount: 10 })).toEqual([]);
    expect(sanitizePassages({ raw, plan: { answerKind: "stuck", ladder: null }, verdict: "wrong", benchmark: target, pageCount: 10 })).toEqual([]);
    expect(sanitizePassages({ raw, plan: { answerKind: "ack", ladder: null }, verdict: "wrong", benchmark: target, pageCount: 10 })).toEqual([]);
  });

  it("highlights where to look with a hint or a taught point", () => {
    expect(sanitizePassages({ raw, plan: { answerKind: "stuck", ladder: "hint" }, verdict: "wrong", benchmark: target, pageCount: 10 })).toHaveLength(1);
    expect(sanitizePassages({ raw, plan: { answerKind: "stuck", ladder: "teach" }, verdict: "wrong", benchmark: target, pageCount: 10 })).toHaveLength(1);
  });

  it("falls back to the benchmark's pages when the model named no usable passage", () => {
    expect(sanitizePassages({ raw: [], plan: attempt, verdict: "wrong", benchmark: target, pageCount: 10 })).toEqual([
      { page: 4, quote: "" },
      { page: 5, quote: "" },
    ]);
    expect(sanitizePassages({ raw: undefined, plan: attempt, verdict: "wrong", benchmark: BENCHMARKS[3], pageCount: 10 })).toEqual([
      { page: BENCHMARKS[3].figure!.page, quote: "" },
    ]);
    expect(sanitizePassages({ raw: [], plan: attempt, verdict: "wrong", benchmark: null, pageCount: 10 })).toEqual([]);
  });
});

describe("map setup and question selection", () => {
  it("assigns required levels by category, with level 4 for the claim and one figure", () => {
    const proposed: Benchmark[] = [
      bench("b1", "question", 4),
      bench("b2", "claim", 2),
      bench("b3", "method", 2),
      bench("b4", "figure", 2, true),
      bench("b5", "figure", 4, true),
      bench("b6", "figure", 4, true),
      bench("b7", "evidence", 3),
      bench("b8", "controls", 3),
      bench("b9", "limits", 3),
      bench("b10", "novelty", 3),
    ];
    const levels = Object.fromEntries(assignRequiredLevels(proposed).map((b) => [b.id, b.required_level]));
    expect(levels).toEqual({ b1: 2, b2: 4, b3: 3, b4: 3, b5: 4, b6: 3, b7: 2, b8: 2, b9: 2, b10: 2 });
    const noneFlagged = assignRequiredLevels(proposed.map((b) => ({ ...b, required_level: 2 as Level })));
    expect(noneFlagged.filter((b) => b.category === "figure").map((b) => b.required_level)).toEqual([4, 3, 3]);
  });

  it("ranks unfinished benchmarks weakest first", () => {
    const progress = initialProgress(BENCHMARKS);
    progress.b1.level = 2; // passed
    progress.b2.level = 3; // 3/4
    progress.b3.level = 1; // 1/3
    expect(rankUnfinished(BENCHMARKS, progress)).toEqual(["b4", "b3", "b2"]);
  });

  it("makes a figure question due after two non-figure questions in a row", () => {
    const progress = initialProgress(BENCHMARKS);
    expect(figureDue(BENCHMARKS, progress, [q(null, 0)])).toBeNull();
    expect(figureDue(BENCHMARKS, progress, [q(null, 0), q("b1", 1)])).toBe("b4");
    expect(figureDue(BENCHMARKS, progress, [q("b1", 1), q("b4", 2)])).toBeNull();
    progress.b4.level = 3;
    expect(figureDue(BENCHMARKS, progress, [q("b1", 1), q("b2", 2)])).toBeNull();
  });

  it("always attaches the benchmark's own figure_ref to a figure question", () => {
    const r = turn({
      progress: initialProgress(BENCHMARKS),
      n: 1,
      question: q(null, 0),
      answer: ANSWER,
      out: { next_question: { text: "What is on each axis?", benchmark_id: "b4", target_level: 1, figure_ref: { page: 99, label: "Figure 9" } } },
    });
    expect(r.nextQuestion?.figure_ref).toEqual({ page: 3, label: "Figure 2" });
    expect(r.nextQuestion?.askedAtTurn).toBe(1);
    expect(r.progress.b4.seen).toBe(true);
  });

  it("drops an out-of-range figure_ref on a non-figure question and an unknown target", () => {
    const r = turn({
      progress: initialProgress(BENCHMARKS),
      n: 1,
      question: q(null, 0),
      answer: ANSWER,
      out: { next_question: { text: "Why?", benchmark_id: "zzz", target_level: 7, figure_ref: { page: 42, label: "Figure 5" } } },
    });
    expect(r.nextQuestion).toMatchObject({ benchmark_id: null, figure_ref: null, target_level: 4 });
  });
});

describe("client payloads", () => {
  it("hides titles of unseen benchmarks and reveals them once seen", () => {
    const progress = initialProgress(BENCHMARKS);
    progress.b1.level = 1;
    progress.b1.seen = true;
    const map = toPublicMap(BENCHMARKS, progress);
    expect(map.benchmarks.map((b) => b.title)).toEqual(["Title of b1", null, null, null]);
    expect(map.benchmarks.map((b) => b.state)).toEqual(["in_progress", "locked", "locked", "locked"]);
    expect(toPublicMap(BENCHMARKS, progress, true).benchmarks.every((b) => b.title !== null)).toBe(true);
  });

  it("never serializes the rubric, misconceptions or figure answers", () => {
    const first = turn({
      progress: initialProgress(BENCHMARKS),
      n: 1,
      question: q("b4", 0),
      answer: ANSWER,
      out: { grades: [{ benchmark_id: "b4", new_level: 1, evidence_quote: "measures strain", status: "advanced" }] },
    });
    const report = buildReport({
      paperTitle: "A paper",
      benchmarks: BENCHMARKS,
      progress: first.progress,
      turns: [
        { n: 1, question: q("b4", 0), answer: ANSWER, answer_kind: "attempt", ladder: null, verdict: "right", correction: "ok", look_at: [], grades: first.grades },
      ],
      gaveUp: true,
    });
    const payload = JSON.stringify({
      map: toPublicMap(BENCHMARKS, first.progress, true),
      grades: toPublicGrades(first.grades),
      question: toPublicQuestion(first.nextQuestion!),
      report,
      text: formatReportText(report),
    });
    expect(payload).not.toMatch(/SECRET/);
    expect(payload).not.toMatch(/rubric|common_misconceptions|if_claim_false|independent_measurement|server_note/);
  });

  it("reports percent below 100 until the session is done", () => {
    const progress = initialProgress(BENCHMARKS);
    for (const b of BENCHMARKS) progress[b.id].level = b.required_level;
    progress.b1.retest = { reason: "corrected", sinceTurn: 2, questionText: "x" };
    expect(toPublicMap(BENCHMARKS, progress).percent).toBe(99);
    progress.b1.retest = null;
    expect(toPublicMap(BENCHMARKS, progress).percent).toBe(100);
  });
});

describe("report", () => {
  it("lists every correction, the three weakest points and unmet benchmarks", () => {
    const progress = initialProgress(BENCHMARKS);
    progress.b1.level = 2;
    progress.b2.level = 1;
    progress.b3.level = 3;
    progress.b3.corrections = 2;
    progress.b4.level = 3;
    progress.b4.taught = true;
    const report = buildReport({
      paperTitle: "GW150914",
      benchmarks: BENCHMARKS,
      progress,
      gaveUp: true,
      turns: [
        { n: 1, question: q(null, 0), answer: "a", answer_kind: "attempt", ladder: null, verdict: "right", correction: "Good.", look_at: [], grades: [] },
        { n: 2, question: q("b3", 1), answer: "b", answer_kind: "attempt", ladder: null, verdict: "wrong", correction: "No, see page 4.", look_at: [], grades: [] },
        { n: 3, question: q("b3", 2), answer: "I understand", answer_kind: "ack", ladder: null, verdict: "wrong", correction: "Say it in your own words.", look_at: [], grades: [] },
        { n: 4, question: q("b4", 3), answer: "", answer_kind: "stuck", ladder: "hint", verdict: "wrong", correction: "Hint: look at the y-axis units.", look_at: [], grades: [] },
      ],
    });
    expect(report.outcome).toBe("gave_up");
    expect(report.turns).toBe(4);
    expect(report.met).toBe(3);
    expect(report.corrections.map((c) => c.turn)).toEqual([2, 4]);
    expect(report.weakest.map((w) => w.id)).toEqual(["b2", "b3", "b4"]);
    expect(report.benchmarks.find((b) => b.id === "b2")?.met).toBe(false);
    const text = formatReportText(report);
    expect(text).toContain("[ ] Claim: Title of b2 - level 1/4");
    expect(text).toContain("No, see page 4.");
  });

  it("says understood only when the done rule holds and the user did not give up", () => {
    const progress = initialProgress(BENCHMARKS);
    for (const b of BENCHMARKS) progress[b.id].level = b.required_level;
    const base = { paperTitle: "P", benchmarks: BENCHMARKS, progress, turns: [] };
    expect(buildReport({ ...base, gaveUp: false }).outcome).toBe("understood");
    expect(buildReport({ ...base, gaveUp: true }).outcome).toBe("gave_up");
    expect(formatReportText(buildReport({ ...base, gaveUp: false }))).toContain("You understand this paper");
  });
});
