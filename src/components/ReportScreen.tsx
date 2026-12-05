"use client";

import { useState } from "react";
import { formatReportText } from "@/lib/engine/report";
import { CATEGORY_LABEL, LEVEL_LABEL } from "@/lib/types";
import type { BenchmarkState, Report, ReportBenchmark } from "@/lib/types";
import { LevelBar } from "./MapPane";

function stateOf(b: ReportBenchmark): BenchmarkState {
  if (b.met) return "passed";
  if (b.needs_retest) return "needs_retest";
  return b.level > 0 ? "in_progress" : "locked";
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard API needs a secure context; fall back to a hidden field.
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

const VERDICT_WORD = { right: "Right", partial: "Partly right", wrong: "Wrong" } as const;

export default function ReportScreen(props: { report: Report; onBack: () => void; onRestart: () => void }) {
  const { report } = props;
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const understood = report.outcome === "understood";

  return (
    <div className="fixed inset-0 z-20 overflow-y-auto bg-paper" data-testid="report">
      <div className="mx-auto max-w-5xl px-8 py-10">
        <p className={`text-lg font-bold uppercase tracking-[0.25em] ${understood ? "text-pass" : "text-partial"}`}>
          {understood ? "Session complete" : "Session ended early"}
        </p>
        <h1 className="mt-2 font-serif text-6xl leading-tight text-ink">
          {understood ? "You understand this paper." : "Not there yet."}
        </h1>
        <p className="mt-3 text-xl text-soft">{report.paper_title}</p>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={async () => {
              setCopied((await copyText(formatReportText(report))) ? "done" : "failed");
              setTimeout(() => setCopied("idle"), 2500);
            }}
            className="rounded-lg bg-accent px-6 py-2.5 text-lg font-bold text-white hover:brightness-110"
          >
            {copied === "done" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy report"}
          </button>
          <button
            type="button"
            onClick={props.onBack}
            className="rounded-lg border-2 border-ink/70 bg-surface px-5 py-2.5 text-lg font-semibold hover:bg-sunken"
          >
            Back to the dialogue
          </button>
          <button
            type="button"
            onClick={props.onRestart}
            className="rounded-lg border-2 border-line bg-surface px-5 py-2.5 text-lg font-semibold text-soft hover:bg-sunken"
          >
            Try another paper
          </button>
        </div>

        <dl className="mt-8 grid grid-cols-3 gap-4">
          {[
            ["Turns", String(report.turns)],
            ["Benchmarks met", `${report.met} / ${report.total}`],
            ["Corrections received", String(report.corrections.length)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl border border-line bg-surface px-5 py-4">
              <dt className="text-sm font-semibold uppercase tracking-wide text-soft">{label}</dt>
              <dd className="mt-1 text-4xl font-bold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>

        <h2 className="mt-10 text-2xl font-bold">Three weakest points to revisit</h2>
        <ol className="mt-3 grid gap-3 md:grid-cols-3">
          {report.weakest.map((w, i) => (
            <li key={w.id} className="rounded-xl border-2 border-partial bg-partial-soft px-4 py-3">
              <span className="text-sm font-bold uppercase tracking-wide text-partial">
                {i + 1}. {CATEGORY_LABEL[w.category]}
              </span>
              <p className="mt-1 text-lg font-semibold leading-snug">{w.title}</p>
              <p className="mt-1 text-base text-soft">{w.why}</p>
            </li>
          ))}
        </ol>

        <h2 className="mt-10 text-2xl font-bold">Benchmarks</h2>
        <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-surface">
          {report.benchmarks.map((b) => (
            <li key={b.id} className="grid grid-cols-[7rem_minmax(0,1fr)_10rem_9rem] items-center gap-4 px-5 py-3">
              <span className="text-sm font-bold uppercase tracking-wide text-soft">{CATEGORY_LABEL[b.category]}</span>
              <span className="text-lg font-medium leading-snug">
                {b.title}
                {b.page_refs.length > 0 && <span className="ml-2 text-sm text-faint">p. {b.page_refs.join(", ")}</span>}
              </span>
              <LevelBar level={b.level} required={b.required_level} state={stateOf(b)} />
              <span className={`text-right text-sm font-bold uppercase tracking-wide ${b.met ? "text-pass" : "text-wrong"}`}>
                {b.met ? `✓ ${LEVEL_LABEL[b.level]}` : `✗ ${LEVEL_LABEL[b.level]} · needs ${LEVEL_LABEL[b.required_level]}`}
              </span>
            </li>
          ))}
        </ul>

        <h2 className="mt-10 text-2xl font-bold">Every correction you received ({report.corrections.length})</h2>
        {report.corrections.length === 0 ? (
          <p className="mt-3 text-lg text-soft">None.</p>
        ) : (
          <ol className="mt-3 space-y-3">
            {report.corrections.map((c) => (
              <li key={c.turn} className="rounded-xl border border-line bg-surface px-5 py-4">
                <p className="text-sm font-bold uppercase tracking-wide text-soft">
                  Turn {c.turn}
                  {c.benchmark_title ? ` · ${c.benchmark_title}` : ""} ·{" "}
                  {c.kind === "hint" ? "Hint" : c.kind === "taught" ? "Taught" : VERDICT_WORD[c.verdict]}
                </p>
                <p className="mt-1 font-serif text-lg text-ink">{c.question}</p>
                <p className="mt-1 text-base text-soft">You: {c.answer}</p>
                <p className="mt-2 text-lg leading-snug">{c.correction}</p>
                {c.look_at.length > 0 && (
                  <p className="mt-2 text-base text-soft">
                    <span className="font-bold text-ink">Re-read:</span>{" "}
                    {c.look_at.map((x) => (x.quote ? `p. ${x.page} \u201C${x.quote}\u201D` : `p. ${x.page}`)).join("; ")}
                  </p>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
