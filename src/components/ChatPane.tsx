"use client";

import { useEffect, useRef, useState } from "react";
import { MAX_ANSWER_CHARS } from "@/lib/constants";
import { CATEGORY_LABEL, LEVEL_LABEL } from "@/lib/types";
import type { FigureRef, PublicMap, PublicQuestion, PublicTurn } from "@/lib/types";
import { figureName } from "./PdfPane";

export type ThreadItem =
  | { kind: "opening"; question: PublicQuestion }
  | { kind: "user"; text: string; idk: boolean }
  | { kind: "agent"; turn: PublicTurn };

function Chip(props: { tone: "right" | "partial" | "wrong" | "neutral"; children: React.ReactNode }) {
  const tone = {
    right: "bg-right text-white",
    partial: "bg-partial text-white",
    wrong: "bg-wrong text-white",
    neutral: "bg-soft text-white",
  }[props.tone];
  return (
    <span className={`inline-flex items-center rounded-md px-3 py-1 text-base font-bold uppercase tracking-wide ${tone}`} data-testid="verdict">
      {props.children}
    </span>
  );
}

function verdictChip(turn: PublicTurn) {
  if (turn.answer_kind === "stuck") return <Chip tone="neutral">No answer</Chip>;
  if (turn.answer_kind === "ack") return <Chip tone="neutral">Not evidence</Chip>;
  if (turn.verdict === "right") return <Chip tone="right">Right</Chip>;
  if (turn.verdict === "partial") return <Chip tone="partial">Partly right</Chip>;
  return <Chip tone="wrong">Wrong</Chip>;
}

function Tag(props: { children: React.ReactNode; className?: string }) {
  return (
    <span className={`rounded border px-2 py-0.5 text-sm font-semibold ${props.className ?? "border-line bg-sunken text-soft"}`}>
      {props.children}
    </span>
  );
}

function ladderTag(turn: PublicTurn) {
  if (turn.ladder === "hint") return <Tag className="border-partial bg-partial-soft text-partial">Hint</Tag>;
  if (turn.ladder === "teach") return <Tag className="border-accent bg-accent-soft text-accent">Taught · re-test later</Tag>;
  if (turn.ladder === "rephrase") return <Tag>Asked another way</Tag>;
  if (turn.answer_kind === "ack") return <Tag>Show it, do not say it</Tag>;
  return null;
}

function gradeTags(turn: PublicTurn, map: PublicMap | null) {
  const out: React.ReactNode[] = [];
  for (const g of turn.grades) {
    const b = map?.benchmarks.find((x) => x.id === g.benchmark_id);
    const name = b ? CATEGORY_LABEL[b.category] : "Benchmark";
    if (g.status === "advanced") {
      out.push(
        <Tag key={g.benchmark_id} className="border-right bg-right-soft text-right">
          ▲ {name}: {LEVEL_LABEL[g.new_level]}
        </Tag>,
      );
    } else if (g.status === "corrected") {
      out.push(
        <Tag key={g.benchmark_id} className="border-partial bg-partial-soft text-partial">
          ↻ {name}: re-test later
        </Tag>,
      );
    }
  }
  return out;
}

function FigureButton(props: { figure: FigureRef; onShow: (f: FigureRef) => void }) {
  return (
    <button
      type="button"
      onClick={() => props.onShow(props.figure)}
      className="mt-3 inline-flex items-center gap-2 rounded-md border-2 border-ink/20 bg-flag px-3 py-1.5 text-base font-bold text-ink hover:brightness-95"
    >
      <span aria-hidden>☞</span> {figureName(props.figure.label)} · page {props.figure.page}
    </button>
  );
}

function QuestionText(props: { question: PublicQuestion; onShow: (f: FigureRef) => void }) {
  return (
    <div className="mt-3">
      <p className="font-serif text-[1.55rem] leading-snug text-ink" data-testid="question">
        {props.question.text}
      </p>
      {props.question.figure_ref && <FigureButton figure={props.question.figure_ref} onShow={props.onShow} />}
    </div>
  );
}

function Thinking(props: { label: string }) {
  return (
    <div className="flex animate-rise items-center gap-3 py-2 text-lg font-medium text-soft" role="status" data-testid="thinking">
      <span className="flex gap-1.5" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span key={i} className="h-2.5 w-2.5 animate-blink rounded-full bg-accent" style={{ animationDelay: `${i * 0.2}s` }} />
        ))}
      </span>
      {props.label}
    </div>
  );
}

export default function ChatPane(props: {
  thread: ThreadItem[];
  map: PublicMap | null;
  thinking: boolean;
  /** Text for the thinking line while the paper is being read. */
  readingLabel: string | null;
  error: string | null;
  canRetry: boolean;
  ended: boolean;
  onSend: (answer: string) => void;
  onIdk: () => void;
  onGiveUp: () => void;
  onRetry: () => void;
  onShowFigure: (f: FigureRef) => void;
  onOpenReport: () => void;
}) {
  const { thread, map, thinking, readingLabel, error, canRetry, ended } = props;
  const [draft, setDraft] = useState("");
  const [confirmQuit, setConfirmQuit] = useState(false);
  const bottom = useRef<HTMLDivElement | null>(null);
  const input = useRef<HTMLTextAreaElement | null>(null);
  const reading = readingLabel !== null;
  const locked = thinking || reading || ended;

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [thread.length, thinking, error]);

  useEffect(() => {
    if (!locked) input.current?.focus();
  }, [locked, thread.length]);

  const send = () => {
    const text = draft.trim();
    if (!text || locked) return;
    setDraft("");
    props.onSend(text);
  };

  return (
    <section className="flex h-full min-h-0 flex-col border-l border-line bg-paper" aria-label="Dialogue">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5" data-testid="thread">
        <div className="mx-auto flex max-w-3xl flex-col gap-5">
          {thread.map((item, i) => {
            if (item.kind === "user") {
              return (
                <div key={i} className="flex animate-rise justify-end">
                  <p
                    className={`max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-br-sm px-4 py-2.5 text-lg leading-snug ${
                      item.idk ? "bg-sunken italic text-soft" : "bg-ink text-white"
                    }`}
                  >
                    {item.text}
                  </p>
                </div>
              );
            }
            if (item.kind === "opening") {
              return (
                <article key={i} className="animate-rise rounded-xl border border-line bg-surface p-5 shadow-sm" data-testid="agent-turn">
                  <span className="text-sm font-bold uppercase tracking-wider text-accent">Prober</span>
                  <QuestionText question={item.question} onShow={props.onShowFigure} />
                </article>
              );
            }
            const { turn } = item;
            return (
              <article key={i} className="animate-rise rounded-xl border border-line bg-surface p-5 shadow-sm" data-testid="agent-turn">
                <div className="flex flex-wrap items-center gap-2">
                  {verdictChip(turn)}
                  {ladderTag(turn)}
                  {gradeTags(turn, map)}
                </div>
                <p className="mt-3 text-lg leading-relaxed text-ink" data-testid="correction">
                  {turn.correction}
                </p>
                {turn.next_question && (
                  <div className="mt-4 border-t border-line pt-1">
                    <QuestionText question={turn.next_question} onShow={props.onShowFigure} />
                  </div>
                )}
              </article>
            );
          })}

          {reading && <Thinking label={readingLabel} />}
          {thinking && <Thinking label="Grading your answer…" />}

          {error && (
            <div className="animate-rise rounded-lg border-2 border-wrong bg-wrong-soft p-4 text-base text-ink" role="alert">
              <p className="font-semibold">{error}</p>
              {canRetry && (
                <button
                  type="button"
                  onClick={props.onRetry}
                  className="mt-3 rounded-md bg-ink px-4 py-1.5 font-semibold text-white hover:bg-ink/85"
                >
                  Try again
                </button>
              )}
            </div>
          )}

          {ended && (
            <div className="animate-rise rounded-xl border-2 border-right bg-right-soft p-5 text-center">
              <p className="text-lg font-semibold">This session is over.</p>
              <button
                type="button"
                onClick={props.onOpenReport}
                className="mt-3 rounded-md bg-right px-5 py-2 text-lg font-bold text-white hover:brightness-110"
              >
                Open the report
              </button>
            </div>
          )}
          <div ref={bottom} />
        </div>
      </div>

      <div className="shrink-0 border-t border-line bg-surface px-6 py-4">
        <div className="mx-auto max-w-3xl">
          <textarea
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value.slice(0, MAX_ANSWER_CHARS))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            rows={3}
            disabled={locked}
            placeholder={reading ? "Prober is reading the paper…" : ended ? "Session over" : "Answer in your own words. Enter to send, Shift+Enter for a new line."}
            aria-label="Your answer"
            className="block w-full resize-none rounded-lg border-2 border-line bg-surface px-4 py-3 text-lg leading-snug text-ink placeholder:text-faint focus:border-accent focus:outline-none disabled:bg-sunken"
          />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={send}
              disabled={locked || draft.trim().length === 0}
              className="rounded-lg bg-accent px-6 py-2 text-lg font-bold text-white hover:brightness-110 disabled:opacity-40"
            >
              Send
            </button>
            <button
              type="button"
              onClick={props.onIdk}
              disabled={locked}
              className="rounded-lg border-2 border-ink/70 bg-surface px-5 py-2 text-lg font-semibold text-ink hover:bg-sunken disabled:opacity-40"
            >
              I don&apos;t know
            </button>
            <div className="ml-auto flex items-center gap-2">
              {confirmQuit ? (
                <>
                  <span className="text-sm font-semibold text-soft">End now and see the report?</span>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmQuit(false);
                      props.onGiveUp();
                    }}
                    className="rounded-md bg-wrong px-3 py-1.5 text-sm font-bold text-white"
                  >
                    Yes, give up
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmQuit(false)}
                    className="rounded-md border border-line px-3 py-1.5 text-sm font-semibold text-soft"
                  >
                    Keep going
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmQuit(true)}
                  disabled={thinking || reading || ended}
                  className="rounded-md border border-wrong/50 px-3 py-1.5 text-sm font-semibold text-wrong hover:bg-wrong-soft disabled:opacity-40"
                >
                  Give up on this session
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
