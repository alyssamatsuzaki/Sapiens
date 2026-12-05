// The end-of-session report. Pure, so it can be unit tested and reused by the
// "Copy report" button.

import { CATEGORY_LABEL, LEVEL_LABEL } from "../types";
import type { Benchmark, Report, ReportBenchmark, ReportCorrection, ReportWeakPoint, TurnRecord } from "../types";
import { isDone, percentComplete, type ProgressMap } from "./rules";

function weakness(b: ReportBenchmark): number {
  return (
    Math.max(0, b.required_level - b.level) * 10 +
    (b.needs_retest ? 5 : 0) +
    (b.taught ? 4 : 0) +
    b.corrections * 3 +
    (b.hinted ? 2 : 0)
  );
}

function whyWeak(b: ReportBenchmark): string {
  const parts: string[] = [];
  if (b.level < b.required_level) {
    parts.push(
      b.level === 0
        ? `never demonstrated (needs ${LEVEL_LABEL[b.required_level].toLowerCase()})`
        : `reached ${LEVEL_LABEL[b.level].toLowerCase()}, needs ${LEVEL_LABEL[b.required_level].toLowerCase()}`,
    );
  }
  if (b.needs_retest) parts.push("still waiting for a re-test");
  if (b.taught) parts.push("had to be taught");
  if (b.corrections > 0) parts.push(`corrected ${b.corrections} time${b.corrections === 1 ? "" : "s"}`);
  if (b.hinted) parts.push("needed a hint");
  if (parts.length === 0) parts.push(`passed at ${LEVEL_LABEL[b.level].toLowerCase()} with no corrections; the thinnest margin`);
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1) + ".";
}

export function buildReport(args: {
  paperTitle: string;
  benchmarks: Benchmark[];
  progress: ProgressMap;
  turns: TurnRecord[];
  gaveUp: boolean;
}): Report {
  const { paperTitle, benchmarks, progress, turns, gaveUp } = args;
  const titleOf = new Map(benchmarks.map((b) => [b.id, b.title]));

  const rows: ReportBenchmark[] = benchmarks.map((b) => {
    const p = progress[b.id];
    return {
      id: b.id,
      category: b.category,
      title: b.title,
      level: p.level,
      required_level: b.required_level,
      met: p.level >= b.required_level && p.retest === null,
      needs_retest: p.retest !== null,
      corrections: p.corrections,
      hinted: p.hinted,
      taught: p.taught,
      page_refs: [...b.page_refs],
    };
  });

  // Every correction the learner received: any real attempt that was not simply right,
  // plus anything that had to be hinted or taught.
  const corrections = turns
    .filter(
      (t) =>
        t.correction.trim().length > 0 &&
        ((t.answer_kind === "attempt" && t.verdict !== "right") ||
          t.ladder === "hint" ||
          t.ladder === "teach" ||
          t.grades.some((g) => g.status === "corrected" || g.status === "taught")),
    )
    .map((t): ReportCorrection => ({
      turn: t.n,
      benchmark_title: t.question.benchmark_id ? (titleOf.get(t.question.benchmark_id) ?? null) : null,
      question: t.question.text,
      answer: t.answer,
      verdict: t.verdict,
      kind:
        t.ladder === "teach" || t.grades.some((g) => g.status === "taught") ? "taught" : t.ladder === "hint" ? "hint" : "correction",
      correction: t.correction,
      look_at: t.look_at.map((x) => ({ page: x.page, quote: x.quote })),
    }));

  const weakest: ReportWeakPoint[] = rows
    .map((b, i) => ({ b, i, w: weakness(b) }))
    .sort((x, y) => y.w - x.w || x.b.level - x.b.required_level - (y.b.level - y.b.required_level) || x.i - y.i)
    .slice(0, 3)
    .map(({ b }) => ({ id: b.id, category: b.category, title: b.title, why: whyWeak(b) }));

  const done = isDone(benchmarks, progress);
  return {
    outcome: done && !gaveUp ? "understood" : "gave_up",
    paper_title: paperTitle,
    turns: turns.length,
    percent: percentComplete(benchmarks, progress),
    met: rows.filter((r) => r.met).length,
    total: rows.length,
    benchmarks: rows,
    corrections,
    weakest,
  };
}

const VERDICT_WORD = { right: "right", partial: "partly right", wrong: "wrong" } as const;

export function formatReportText(r: Report): string {
  const lines: string[] = [];
  lines.push(`Prober report: ${r.paper_title}`);
  lines.push(
    r.outcome === "understood"
      ? `Result: You understand this paper. ${r.met}/${r.total} benchmarks met in ${r.turns} turns.`
      : `Result: Session ended early. ${r.met}/${r.total} benchmarks met (${r.percent}%) in ${r.turns} turns.`,
  );
  lines.push("");
  lines.push("Benchmarks");
  for (const b of r.benchmarks) {
    const mark = b.met ? "[x]" : "[ ]";
    const extra = [
      b.needs_retest ? "needs re-test" : "",
      b.taught ? "taught" : "",
      b.corrections ? `${b.corrections} correction${b.corrections === 1 ? "" : "s"}` : "",
    ]
      .filter(Boolean)
      .join(", ");
    lines.push(
      `${mark} ${CATEGORY_LABEL[b.category]}: ${b.title} - level ${b.level}/${b.required_level} (${LEVEL_LABEL[b.level]})${extra ? ` - ${extra}` : ""}`,
    );
  }
  lines.push("");
  lines.push("Three weakest points to revisit");
  r.weakest.forEach((w, i) => lines.push(`${i + 1}. ${CATEGORY_LABEL[w.category]}: ${w.title} - ${w.why}`));
  lines.push("");
  lines.push(`Corrections received (${r.corrections.length})`);
  if (r.corrections.length === 0) lines.push("None.");
  for (const c of r.corrections) {
    lines.push(`Turn ${c.turn}${c.benchmark_title ? ` (${c.benchmark_title})` : ""}`);
    lines.push(`  Q: ${c.question}`);
    lines.push(`  You: ${c.answer}`);
    if (c.look_at.length) lines.push(`  Re-read: ${c.look_at.map((x) => (x.quote ? `p. ${x.page} "${x.quote}"` : `p. ${x.page}`)).join("; ")}`);
    lines.push(`  ${c.kind === "hint" ? "Hint" : c.kind === "taught" ? "Taught" : `Correction (${VERDICT_WORD[c.verdict]})`}: ${c.correction}`);
  }
  return lines.join("\n");
}
