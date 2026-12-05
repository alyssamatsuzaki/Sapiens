// pdf.js is loaded only in the browser (it touches DOM globals when evaluated).

import type { PDFDocumentProxy } from "pdfjs-dist";

type PdfJs = typeof import("pdfjs-dist");

const ASSETS = "/pdfjs/";
let lib: Promise<PdfJs> | null = null;

function loadPdfJs(): Promise<PdfJs> {
  lib ??= import("pdfjs-dist/legacy/build/pdf.mjs").then((m) => {
    m.GlobalWorkerOptions.workerSrc = `${ASSETS}pdf.worker.min.mjs`;
    return m;
  });
  return lib;
}

export async function openPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  const pdfjs = await loadPdfJs();
  return pdfjs.getDocument({
    // pdf.js hands the buffer to its worker, so give it a copy.
    data: bytes.slice(),
    cMapUrl: `${ASSETS}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    wasmUrl: `${ASSETS}wasm/`,
    iccUrl: `${ASSETS}iccs/`,
    disableWorkerRendering: true,
  }).promise;
}

/** Where a caption such as "Figure 2" starts on a page, as fractions of the page box. */
export interface LabelSpot {
  top: number;
  height: number;
}

function labelPattern(label: string): RegExp | null {
  const m = label.match(/(fig(?:ure)?|table|tab|scheme|chart|algorithm|box)\.?\s*([A-Z]?\d+)/i);
  if (!m) return null;
  const kind = m[1].toLowerCase();
  const word = kind.startsWith("fig") ? "fig(?:ure|\\.)?" : kind.startsWith("tab") ? "tab(?:le|\\.)?" : kind;
  return new RegExp(`\\b${word}\\s*\\.?\\s*${m[2]}(?!\\d)`, "gi");
}

/** Find the caption for a figure label using the page's text layer. Returns null if it cannot be found. */
export async function locateLabel(doc: PDFDocumentProxy, pageNumber: number, label: string): Promise<LabelSpot | null> {
  const pattern = labelPattern(label);
  if (!pattern) return null;
  try {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();

    let text = "";
    const spans: { start: number; end: number; x: number; y: number; h: number }[] = [];
    for (const item of content.items) {
      if (!("str" in item)) continue;
      const start = text.length;
      text += item.str;
      spans.push({ start, end: text.length, x: item.transform[4], y: item.transform[5], h: item.height || 10 });
      text += item.hasEOL ? "\n" : "";
    }

    let best: { score: number; span: (typeof spans)[number] } | null = null;
    for (const m of text.matchAll(pattern)) {
      const at = m.index;
      const span = spans.find((s) => at >= s.start && at < s.end) ?? spans.find((s) => s.start >= at);
      if (!span) continue;
      const lineStart = text.lastIndexOf("\n", at - 1) + 1;
      const startsLine = text.slice(lineStart, at).trim() === "";
      const after = text.slice(at + m[0].length, at + m[0].length + 2);
      // A caption starts a line and is followed by punctuation; an in-text mention usually is neither.
      const score = (startsLine ? 2 : 0) + (/^\s?[.:|]/.test(after) ? 1 : 0);
      if (!best || score > best.score) best = { score, span };
    }
    if (!best) return null;

    const [, vy] = viewport.convertToViewportPoint(best.span.x, best.span.y);
    const h = Math.max(best.span.h, 8);
    return {
      top: Math.max(0, Math.min(1, (vy - h * 1.25) / viewport.height)),
      height: Math.min(0.2, (h * 1.9) / viewport.height),
    };
  } catch {
    return null;
  }
}

// ---------- Finding a quoted passage in the page text ----------

/** A box on a page, as fractions of the page's width and height. */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PassageSpot {
  /** The page the words were actually found on; it can differ from the page the model gave. */
  page: number;
  rects: Rect[];
}

interface PageIndex {
  /** Letters and digits of the page, lower-cased, with everything else removed. */
  stream: string;
  /** For each character of `stream`: which text item it came from, and where in that item. */
  item: number[];
  offset: number[];
  boxes: { x: number; y: number; width: number; height: number; length: number }[];
  convert: (rect: number[]) => number[];
  pageWidth: number;
  pageHeight: number;
}

/** Comparing letters and digits only makes the search immune to spacing, line-break hyphens and quote styles. */
function lettersOnly(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

const pageIndexes = new WeakMap<PDFDocumentProxy, Map<number, Promise<PageIndex>>>();

function indexPage(doc: PDFDocumentProxy, pageNumber: number): Promise<PageIndex> {
  let perDoc = pageIndexes.get(doc);
  if (!perDoc) pageIndexes.set(doc, (perDoc = new Map()));
  let index = perDoc.get(pageNumber);
  if (!index) {
    index = (async () => {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const out: PageIndex = {
        stream: "",
        item: [],
        offset: [],
        boxes: [],
        convert: ([x0, y0, x1, y1]) => [...viewport.convertToViewportPoint(x0, y0), ...viewport.convertToViewportPoint(x1, y1)],
        pageWidth: viewport.width,
        pageHeight: viewport.height,
      };
      for (const it of content.items) {
        if (!("str" in it) || !it.str) continue;
        const height = it.height || Math.hypot(it.transform[2], it.transform[3]) || 10;
        const box = out.boxes.push({ x: it.transform[4], y: it.transform[5], width: it.width, height, length: it.str.length }) - 1;
        for (let c = 0; c < it.str.length; c++) {
          for (const ch of lettersOnly(it.str[c])) {
            out.stream += ch;
            out.item.push(box);
            out.offset.push(c);
          }
        }
      }
      return out;
    })();
    perDoc.set(pageNumber, index);
  }
  return index;
}

/** Start and end (exclusive) of the quote in the page's letter stream, or null. */
export function findInStream(stream: string, quote: string): [number, number] | null {
  const q = lettersOnly(quote);
  if (q.length < 8) return null;
  const exact = stream.indexOf(q);
  if (exact >= 0) return [exact, exact + q.length];

  // The model's copy can differ from the extracted text by a symbol or a dropped word.
  // Find a long piece of the quote, then grow the match in both directions.
  for (const size of [48, 28]) {
    if (q.length < size + 4) continue;
    for (const from of [0, Math.floor((q.length - size) / 2), q.length - size]) {
      const at = stream.indexOf(q.slice(from, from + size));
      if (at < 0) continue;
      let start = at;
      let qStart = from;
      while (start > 0 && qStart > 0 && stream[start - 1] === q[qStart - 1]) {
        start--;
        qStart--;
      }
      let end = at + size;
      let qEnd = from + size;
      while (end < stream.length && qEnd < q.length && stream[end] === q[qEnd]) {
        end++;
        qEnd++;
      }
      return [start, end];
    }
  }
  return null;
}

function rectsFor(index: PageIndex, start: number, end: number): Rect[] {
  // Per text item, the first and last character of the item that the match covers.
  const spans = new Map<number, [number, number]>();
  for (let i = start; i < end; i++) {
    const span = spans.get(index.item[i]);
    if (!span) spans.set(index.item[i], [index.offset[i], index.offset[i]]);
    else span[1] = index.offset[i];
  }
  const raw: Rect[] = [];
  for (const [boxIndex, [first, last]] of spans) {
    const b = index.boxes[boxIndex];
    if (b.width <= 0) continue;
    // Character positions inside an item are estimated from its width.
    const x0 = b.x + b.width * (first / b.length);
    const x1 = b.x + b.width * ((last + 1) / b.length);
    const [ax, ay, bx, by] = index.convert([x0, b.y - b.height * 0.25, x1, b.y + b.height * 0.85]);
    raw.push({
      left: Math.min(ax, bx) / index.pageWidth,
      top: Math.min(ay, by) / index.pageHeight,
      width: Math.abs(bx - ax) / index.pageWidth,
      height: Math.abs(by - ay) / index.pageHeight,
    });
  }
  // Join the pieces of one line into a single bar.
  raw.sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: Rect[] = [];
  for (const r of raw) {
    const prev = lines[lines.length - 1];
    if (prev && Math.abs(prev.top - r.top) < prev.height * 0.5 && r.left <= prev.left + prev.width + 0.03) {
      const right = Math.max(prev.left + prev.width, r.left + r.width);
      const bottom = Math.max(prev.top + prev.height, r.top + r.height);
      prev.top = Math.min(prev.top, r.top);
      prev.width = right - prev.left;
      prev.height = bottom - prev.top;
    } else {
      lines.push({ ...r });
    }
  }
  return lines;
}

/**
 * Find quoted words in the paper. Looks on the given page first, then on the pages
 * around it, because a page number from the model can be off by one or two.
 */
export async function locatePassage(doc: PDFDocumentProxy, pageNumber: number, quote: string): Promise<PassageSpot | null> {
  if (lettersOnly(quote).length < 8) return null;
  const order = [pageNumber];
  for (let d = 1; d < doc.numPages; d++) order.push(pageNumber + d, pageNumber - d);
  for (const p of order) {
    if (p < 1 || p > doc.numPages) continue;
    try {
      const index = await indexPage(doc, p);
      const hit = findInStream(index.stream, quote);
      if (!hit) continue;
      const rects = rectsFor(index, hit[0], hit[1]);
      if (rects.length > 0) return { page: p, rects };
    } catch {
      // A page without readable text: keep looking.
    }
  }
  return null;
}
