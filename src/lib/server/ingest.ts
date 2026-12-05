// Ingest: check the PDF, have the model read it and build the hidden understanding map.

import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { MAX_BENCHMARKS, MAX_PDF_BYTES, MAX_PDF_PAGES, MIN_BENCHMARKS } from "../constants";
import { toPublicMap, toPublicQuestion } from "../engine/public";
import { assignRequiredLevels, initialProgress } from "../engine/rules";
import { CATEGORIES } from "../types";
import type { Benchmark, IngestResponse, Level, Question } from "../types";
import { callTool, pdfBlock, text } from "./anthropic";
import { ProberError } from "./errors";
import { MAP_TASK, MAP_TOOL, buildMapBlock } from "./prompts";
import { MapSchema, type RawMap } from "./schemas";
import { removePdf, saveSession, writePdf, type Session } from "./sessions";

const MB = 1024 * 1024;

async function countPages(bytes: Uint8Array, clientHint: number | null): Promise<number> {
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    return doc.getPageCount();
  } catch {
    // Some valid PDFs trip the parser. Fall back to the count the browser's PDF renderer found.
    if (clientHint && clientHint > 0) return clientHint;
    throw new ProberError("bad_pdf", "This file could not be read as a PDF. It may be damaged or password protected.", 400);
  }
}

export async function checkPdf(bytes: Uint8Array, clientPageHint: number | null): Promise<number> {
  if (bytes.byteLength === 0) throw new ProberError("empty_file", "The uploaded file is empty.", 400);
  if (bytes.byteLength > MAX_PDF_BYTES) {
    throw new ProberError(
      "too_large",
      `This PDF is ${(bytes.byteLength / MB).toFixed(1)} MB. The limit is ${MAX_PDF_BYTES / MB} MB.`,
      413,
    );
  }
  const head = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
  if (!head.includes("%PDF-")) throw new ProberError("not_pdf", "That file is not a PDF. Upload the paper as a .pdf file.", 400);
  const pages = await countPages(bytes, clientPageHint);
  if (pages > MAX_PDF_PAGES) {
    throw new ProberError("too_many_pages", `This PDF has ${pages} pages. The limit is ${MAX_PDF_PAGES} pages.`, 413);
  }
  if (pages < 1) throw new ProberError("bad_pdf", "This PDF has no pages.", 400);
  return pages;
}

/** Problems worth one retry. Coverage follows the spec for the understanding map. */
function mapProblems(raw: RawMap): string[] {
  const problems: string[] = [];
  const n = raw.benchmarks.length;
  if (n < MIN_BENCHMARKS || n > MAX_BENCHMARKS) {
    problems.push(`there are ${n} benchmarks; write between ${MIN_BENCHMARKS} and ${MAX_BENCHMARKS}`);
  }
  const count = (c: string) => raw.benchmarks.filter((b) => b.category === c).length;
  for (const c of CATEGORIES) {
    if (c === "figure") continue;
    if (count(c) === 0) problems.push(`no "${c}" benchmark`);
  }
  if (count("claim") > 1) problems.push("more than one claim benchmark; keep exactly one");
  if (raw.has_figures && count("figure") === 0) problems.push("the paper has figures but there is no figure benchmark");
  raw.benchmarks.forEach((b, i) => {
    if (b.category === "figure" && !b.figure) problems.push(`benchmark ${i + 1} is a figure benchmark without a figure object`);
    if (b.rubric.filter((r) => r.trim()).length === 0) problems.push(`benchmark ${i + 1} has an empty rubric`);
  });
  return problems;
}

function usable(raw: RawMap): boolean {
  return (
    raw.benchmarks.length >= 4 &&
    raw.benchmarks.length <= MAX_BENCHMARKS + 4 &&
    raw.benchmarks.some((b) => b.category === "claim") &&
    raw.benchmarks.every((b) => b.rubric.some((r) => r.trim()))
  );
}

function clean(list: string[]): string[] {
  return list.map((s) => s.trim()).filter(Boolean);
}

export function normalizeMap(raw: RawMap, pageCount: number): Benchmark[] {
  const clampPage = (p: number) => Math.max(1, Math.min(pageCount, Math.trunc(p)));
  const benchmarks: Benchmark[] = raw.benchmarks.map((b, i) => {
    const pages = [...new Set(b.page_refs.filter((p) => p >= 1 && p <= pageCount).map((p) => Math.trunc(p)))].sort((x, y) => x - y);
    let figure: Benchmark["figure"] = null;
    if (b.category === "figure") {
      const label = b.figure?.label.trim() || b.title.match(/fig(?:ure)?\.?\s*\d+[a-z]?/i)?.[0] || "the figure";
      figure = {
        page: clampPage(b.figure?.page ?? pages[0] ?? 1),
        label,
        axes: b.figure?.axes.trim() ?? "",
        independent_measurement: b.figure?.independent_measurement.trim() ?? "",
        if_claim_false: b.figure?.if_claim_false.trim() ?? "",
      };
      if (!pages.includes(figure.page)) pages.unshift(figure.page);
    }
    return {
      id: `b${i + 1}`,
      category: b.category,
      title: b.title.trim(),
      page_refs: pages,
      rubric: clean(b.rubric),
      common_misconceptions: clean(b.common_misconceptions),
      required_level: Math.max(0, Math.min(4, b.required_level)) as Level,
      figure,
    };
  });
  return assignRequiredLevels(benchmarks);
}

/**
 * Demo knob: PROBER_MAX_REQUIRED_LEVEL=1..3 lowers every required level to at most that,
 * so a session can reach the end screen in a few turns. Unset, the spec's levels apply.
 */
function requiredLevelCap(): Level | null {
  const n = Number(process.env.PROBER_MAX_REQUIRED_LEVEL);
  return n === 1 || n === 2 || n === 3 ? n : null;
}

/**
 * Test hook: with PROBER_E2E_DUMP=<file>, the private map is written to that local file so
 * the end-to-end test can check that none of it shows up in what the browser receives.
 * It is never sent over the network.
 */
async function dumpForTest(benchmarks: Benchmark[]): Promise<void> {
  const file = process.env.PROBER_E2E_DUMP;
  if (file) await writeFile(file, JSON.stringify({ benchmarks }, null, 1));
}

export async function ingestPdf(bytes: Uint8Array, clientPageHint: number | null): Promise<IngestResponse> {
  const pageCount = await checkPdf(bytes, clientPageHint);
  const id = randomUUID();
  const pdfPath = await writePdf(id, bytes);

  try {
    const base64 = Buffer.from(bytes).toString("base64");
    const { data: raw, meta } = await callTool({
      toolName: MAP_TOOL,
      content: [pdfBlock(base64), text(MAP_TASK)],
      maxTokens: 20000,
      schema: MapSchema,
      check: mapProblems,
      acceptOnFinalAttempt: usable,
    });

    const benchmarks = normalizeMap(raw, pageCount);
    const cap = requiredLevelCap();
    if (cap) for (const b of benchmarks) b.required_level = Math.min(b.required_level, cap) as Level;
    await dumpForTest(benchmarks);
    const opening: Question = {
      text: raw.opening_question.trim(),
      benchmark_id: null,
      target_level: 1,
      figure_ref: null,
      askedAtTurn: 0,
    };
    const session: Session = {
      id,
      createdAt: Date.now(),
      pdfPath,
      paperTitle: raw.paper_title.trim(),
      pageCount,
      benchmarks,
      mapBlock: buildMapBlock(raw.paper_title.trim(), pageCount, benchmarks),
      progress: initialProgress(benchmarks),
      turns: [],
      currentQuestion: opening,
      userLevel: null,
      done: false,
      gaveUp: false,
      busy: false,
    };
    saveSession(session);

    return {
      session_id: id,
      paper_title: session.paperTitle,
      page_count: pageCount,
      map: toPublicMap(benchmarks, session.progress),
      question: toPublicQuestion(opening),
      meta,
    };
  } catch (err) {
    await removePdf(pdfPath);
    throw err;
  }
}
