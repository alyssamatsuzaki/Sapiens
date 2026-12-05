// Serializers for everything the browser is allowed to see. Built field by field
// (never by spreading a Benchmark) so the rubric cannot leak by accident.

import type {
  AppliedGrade,
  Benchmark,
  PublicGrade,
  PublicMap,
  PublicQuestion,
  Question,
} from "../types";
import { benchmarkState, percentComplete, type ProgressMap } from "./rules";

export function toPublicMap(benchmarks: Benchmark[], progress: ProgressMap, revealAll = false): PublicMap {
  return {
    percent: percentComplete(benchmarks, progress),
    benchmarks: benchmarks.map((b) => {
      const p = progress[b.id];
      const state = benchmarkState(b, p);
      return {
        id: b.id,
        category: b.category,
        title: revealAll || state !== "locked" ? b.title : null,
        level: p.level,
        required_level: b.required_level,
        state,
      };
    }),
  };
}

export function toPublicQuestion(q: Question): PublicQuestion {
  return {
    text: q.text,
    benchmark_id: q.benchmark_id,
    target_level: q.target_level,
    figure_ref: q.figure_ref ? { page: q.figure_ref.page, label: q.figure_ref.label } : null,
  };
}

export function toPublicGrades(grades: AppliedGrade[]): PublicGrade[] {
  return grades.map((g) => ({
    benchmark_id: g.benchmark_id,
    new_level: g.new_level,
    evidence_quote: g.evidence_quote,
    status: g.status,
  }));
}
