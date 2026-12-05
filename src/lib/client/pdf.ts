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
