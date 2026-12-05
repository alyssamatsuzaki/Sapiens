"use client";

import { CATEGORY_LABEL, LEVEL_LABEL } from "@/lib/types";
import type { BenchmarkState, Level, PublicBenchmark, PublicMap } from "@/lib/types";

const STATE_LABEL: Record<BenchmarkState, string> = {
  locked: "Locked",
  in_progress: "In progress",
  needs_retest: "Needs re-test",
  passed: "Passed",
};

const STATE_TEXT: Record<BenchmarkState, string> = {
  locked: "text-faint",
  in_progress: "text-accent",
  needs_retest: "text-partial",
  passed: "text-right",
};

const FILL: Record<BenchmarkState, string> = {
  locked: "bg-faint",
  in_progress: "bg-accent",
  needs_retest: "bg-partial",
  passed: "bg-right",
};

/** Four segments: recall, explain, apply, critique. Segments past the required level are faint. */
export function LevelBar(props: { level: Level; required: Level; state: BenchmarkState }) {
  const { level, required, state } = props;
  return (
    <div
      className="flex gap-1"
      role="img"
      aria-label={`Level ${level} of ${required} required: ${LEVEL_LABEL[level]}`}
      title={`${LEVEL_LABEL[level]} · needs ${LEVEL_LABEL[required]}`}
    >
      {[1, 2, 3, 4].map((seg) => {
        const filled = seg <= level;
        const needed = seg <= required;
        return (
          <span
            key={`${seg}-${filled}`}
            className={`h-3 flex-1 origin-bottom rounded-sm ${
              filled
                ? `${FILL[state]} animate-pop`
                : needed
                  ? "border-2 border-soft/60 bg-surface"
                  : "border border-dashed border-line bg-transparent"
            }`}
          />
        );
      })}
    </div>
  );
}

function Row(props: { b: PublicBenchmark; asking: boolean }) {
  const { b, asking } = props;
  const locked = b.title === null;
  return (
    <li
      className={`border-l-4 px-4 py-3 ${asking ? "border-accent bg-accent-soft" : "border-transparent"}`}
      data-state={b.state}
      data-benchmark={b.id}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-soft">{CATEGORY_LABEL[b.category]}</span>
        <span className={`shrink-0 text-xs font-bold uppercase tracking-wide ${STATE_TEXT[b.state]}`}>
          {b.state === "passed" ? "✓ " : b.state === "needs_retest" ? "↻ " : ""}
          {asking && b.state !== "passed" ? "Asking now" : STATE_LABEL[b.state]}
        </span>
      </div>
      <p className={`mt-0.5 leading-snug ${locked ? "italic text-faint" : "font-medium text-ink"}`}>
        {locked ? `${CATEGORY_LABEL[b.category]} (hidden until asked)` : b.title}
      </p>
      <div className="mt-2">
        <LevelBar level={b.level} required={b.required_level} state={b.state} />
      </div>
    </li>
  );
}

export default function MapPane(props: { map: PublicMap | null; askingId: string | null }) {
  const { map, askingId } = props;
  const passed = map ? map.benchmarks.filter((b) => b.state === "passed").length : 0;

  return (
    <section className="flex h-full min-h-0 flex-col border-l border-line bg-surface" aria-label="Understanding map">
      <div className="shrink-0 border-b border-line px-4 pb-3 pt-2.5">
        <div className="flex items-baseline justify-between">
          <span className="text-sm font-semibold uppercase tracking-wide text-soft">Understanding</span>
          {map && (
            <span className="text-sm text-soft">
              {passed}/{map.benchmarks.length} passed
            </span>
          )}
        </div>
        <div className="mt-1 flex items-end gap-3">
          <span className="text-5xl font-bold tabular-nums leading-none" data-testid="percent">
            {map ? map.percent : 0}%
          </span>
          <div className="mb-1.5 h-3 flex-1 overflow-hidden rounded-full bg-sunken">
            <div
              className="h-full rounded-full bg-right transition-[width] duration-700"
              style={{ width: `${map ? map.percent : 0}%` }}
            />
          </div>
        </div>
        <p className="mt-2 text-xs text-faint">Each bar: recall · explain · apply · critique. Solid outline = required.</p>
      </div>

      {map ? (
        <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
          {map.benchmarks.map((b) => (
            <Row key={b.id} b={b} asking={b.id === askingId} />
          ))}
        </ul>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden px-4 py-3">
          <p className="text-sm text-soft">Prober is working out what you would need to know to understand this paper.</p>
          <ul className="mt-4 space-y-5">
            {Array.from({ length: 8 }, (_, i) => (
              <li key={i} className="animate-pulse" style={{ animationDelay: `${i * 120}ms` }}>
                <div className="h-3 w-20 rounded bg-sunken" />
                <div className="mt-2 h-4 w-4/5 rounded bg-sunken" />
                <div className="mt-2 h-3 rounded bg-sunken" />
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
