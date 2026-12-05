"use client";

import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { locateLabel, locatePassage, type LabelSpot, type Rect } from "@/lib/client/pdf";
import type { Passage } from "@/lib/types";

export interface FigureFocus {
  page: number;
  label: string;
  /** Changes on every request, so asking for the same figure twice scrolls twice. */
  nonce: number;
  /** False when something else (a passage to re-read) should keep the scroll position. */
  scroll: boolean;
}

/** The passages the reader was sent back to after a missed answer. */
export interface PassageFocus {
  items: Passage[];
  /** Which one to scroll to. */
  index: number;
  nonce: number;
}

/** One passage as drawn on a page: its number in the list, and its boxes (null = the whole page). */
interface Mark {
  n: number;
  rects: Rect[] | null;
}

interface PageSize {
  width: number;
  height: number;
}

const GAP = 14;
const ZOOMS = [1, 1.25, 1.5, 2];

/** "Fig. 2" and "figure 2" both read as "Figure 2" in the banner. */
export function figureName(label: string): string {
  const m = label.match(/^fig(?:ure)?\.?\s*(.+)$/i);
  return m ? `Figure ${m[1]}` : label;
}

function PdfPage(props: {
  doc: PDFDocumentProxy;
  number: number;
  size: PageSize;
  cssWidth: number;
  root: HTMLElement | null;
  highlight: { label: string; spot: LabelSpot | null } | null;
  marks: Mark[];
  register: (n: number, el: HTMLDivElement | null) => void;
}) {
  const { doc, number, size, cssWidth, root, highlight, marks, register } = props;
  const wholePage = marks.filter((m) => m.rects === null);
  const holder = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [near, setNear] = useState(false);
  const cssHeight = (cssWidth * size.height) / size.width;

  useEffect(() => {
    const el = holder.current;
    if (!el || !root) return;
    const io = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { root, rootMargin: "900px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  // Render only pages near the viewport, and free the bitmap when they scroll away.
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    if (!near || cssWidth < 50) {
      c.width = 0;
      c.height = 0;
      return;
    }
    let cancelled = false;
    let task: RenderTask | null = null;
    void (async () => {
      try {
        const page = await doc.getPage(number);
        if (cancelled) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: (cssWidth / size.width) * dpr });
        c.width = Math.floor(viewport.width);
        c.height = Math.floor(viewport.height);
        task = page.render({ canvas: c, viewport });
        await task.promise;
      } catch {
        // Cancelled renders reject; a page that fails to draw stays blank.
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, number, near, cssWidth, size.width]);

  return (
    <div
      ref={(el) => {
        holder.current = el;
        register(number, el);
      }}
      data-page={number}
      className={`relative mx-auto shrink-0 bg-white shadow-sm transition-shadow ${
        highlight ? "ring-4 ring-flag" : wholePage.length > 0 ? "ring-4 ring-mark" : "ring-1 ring-line"
      }`}
      style={{ width: cssWidth, height: cssHeight }}
    >
      <canvas ref={canvas} className="block h-full w-full" />
      <span className="absolute right-2 top-2 rounded bg-ink/70 px-1.5 py-0.5 text-xs font-medium text-white">
        {number}
      </span>
      {marks.map((m) =>
        (m.rects ?? []).map((r, i) => (
          <div
            key={`${m.n}-${i}`}
            data-testid="passage-highlight"
            className="pointer-events-none absolute rounded-sm bg-mark/55 mix-blend-multiply"
            style={{ left: `${r.left * 100}%`, top: `${r.top * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%` }}
          />
        )),
      )}
      {marks.map((m) =>
        m.rects && m.rects.length > 0 ? (
          <span
            key={`badge-${m.n}`}
            className="pointer-events-none absolute left-1 flex h-6 w-6 -translate-y-1/4 items-center justify-center rounded-full bg-ink text-sm font-bold text-white ring-2 ring-mark"
            style={{ top: `${m.rects[0].top * 100}%` }}
          >
            {m.n}
          </span>
        ) : null,
      )}
      {wholePage.length > 0 && (
        <div className="pointer-events-none absolute left-0 top-9 rounded-r-md bg-mark px-2 py-1 text-sm font-bold text-ink" data-testid="page-mark">
          {wholePage.map((m) => m.n).join(", ")} · Re-read this page
        </div>
      )}
      {highlight?.spot && (
        <div
          className="pointer-events-none absolute inset-x-0 border-y-2 border-flag bg-flag/25 mix-blend-multiply"
          style={{ top: `${highlight.spot.top * 100}%`, height: `${highlight.spot.height * 100}%` }}
        />
      )}
      {highlight && (
        <div
          className="pointer-events-none absolute left-0 -translate-y-full rounded-tr-md bg-flag px-2 py-1 text-sm font-bold text-ink"
          style={{ top: highlight.spot ? `${highlight.spot.top * 100}%` : "2.2rem" }}
        >
          {figureName(highlight.label)}
        </div>
      )}
    </div>
  );
}

export default function PdfPane(props: {
  doc: PDFDocumentProxy | null;
  fileName: string;
  /** Shown instead of the pages when the browser could not open the PDF. */
  problem: string | null;
  focus: FigureFocus | null;
  passages: PassageFocus | null;
}) {
  const { doc, fileName, problem, focus, passages } = props;
  const scroller = useRef<HTMLDivElement | null>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const pageEls = useRef(new Map<number, HTMLDivElement>());
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [paneWidth, setPaneWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [spot, setSpot] = useState<{ nonce: number; spot: LabelSpot | null } | null>(null);
  /** Where each passage was found: its real page and its boxes, or just the page it was said to be on. */
  const [found, setFound] = useState<{ nonce: number; spots: { page: number; rects: Rect[] | null }[] } | null>(null);

  const register = useCallback((n: number, el: HTMLDivElement | null) => {
    if (el) pageEls.current.set(n, el);
    else pageEls.current.delete(n);
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    setRoot(el);
    const measure = () => setPaneWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    void (async () => {
      const out: PageSize[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const v = page.getViewport({ scale: 1 });
        out.push({ width: v.width, height: v.height });
      }
      if (!cancelled) setSizes(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [doc]);

  const cssWidth = Math.max(0, Math.floor((paneWidth - 2 * GAP) * zoom));
  const ready = doc !== null && sizes.length > 0 && cssWidth > 0;
  const focusPage = focus ? Math.min(Math.max(1, focus.page), Math.max(1, sizes.length)) : null;

  const scrollToFocus = useCallback(
    (found: LabelSpot | null) => {
      const el = scroller.current;
      const pageEl = focusPage ? pageEls.current.get(focusPage) : null;
      if (!el || !pageEl) return;
      const pageTop = pageEl.offsetTop;
      // Captions sit under their figure, so leave room above the caption line.
      const target = found ? pageTop + found.top * pageEl.offsetHeight - el.clientHeight * 0.68 : pageTop - GAP;
      el.scrollTo({ top: Math.max(pageTop - GAP, target), behavior: "smooth" });
    },
    [focusPage],
  );

  // Jump to the figure the current question is about.
  useEffect(() => {
    if (!focus || !doc || !ready || !focusPage) return;
    let cancelled = false;
    if (focus.scroll) scrollToFocus(null);
    void locateLabel(doc, focusPage, focus.label).then((caption) => {
      if (cancelled) return;
      setSpot({ nonce: focus.nonce, spot: caption });
      if (caption && focus.scroll) scrollToFocus(caption);
    });
    return () => {
      cancelled = true;
    };
    // The nonce identifies the request; zoom changes must not re-trigger the jump.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.nonce, doc, ready]);

  const currentSpot = focus && spot?.nonce === focus.nonce ? spot.spot : null;

  const scrollToPassage = useCallback((target: { page: number; rects: Rect[] | null } | undefined) => {
    const el = scroller.current;
    const pageEl = target ? pageEls.current.get(target.page) : null;
    if (!el || !pageEl || !target) return;
    const first = target.rects?.[0];
    const top = first ? pageEl.offsetTop + first.top * pageEl.offsetHeight - el.clientHeight * 0.3 : pageEl.offsetTop - GAP;
    el.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }, []);

  // Find and highlight the passages the reader was sent back to, and scroll to the chosen one.
  useEffect(() => {
    if (!passages || !doc || !ready) return;
    let cancelled = false;
    const clamp = (p: number) => Math.min(Math.max(1, p), doc.numPages);
    void Promise.all(
      passages.items.map(async (item) => {
        const hit = item.quote ? await locatePassage(doc, clamp(item.page), item.quote) : null;
        return hit ? { page: hit.page, rects: hit.rects } : { page: clamp(item.page), rects: null };
      }),
    ).then((spots) => {
      if (cancelled) return;
      setFound({ nonce: passages.nonce, spots });
      // Wait a frame so the highlighted page is laid out before scrolling to it.
      requestAnimationFrame(() => scrollToPassage(spots[passages.index] ?? spots[0]));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passages?.nonce, doc, ready]);

  const spots = passages && found?.nonce === passages.nonce ? found.spots : [];
  const marksFor = (page: number): Mark[] => spots.flatMap((sp, i) => (sp.page === page ? [{ n: i + 1, rects: sp.rects }] : []));
  const passagePages = [...new Set(spots.map((sp) => sp.page))].sort((a, b) => a - b);

  return (
    <section className="flex h-full min-h-0 flex-col bg-sunken" aria-label="Paper">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-surface px-4 text-sm">
        <span className="font-semibold uppercase tracking-wide text-soft">Paper</span>
        <span className="min-w-0 flex-1 truncate text-faint" title={fileName}>
          {fileName}
          {sizes.length > 0 ? ` · ${sizes.length} pages` : ""}
        </span>
        <div className="flex items-center gap-1" role="group" aria-label="Zoom">
          <button
            type="button"
            className="h-7 w-7 rounded border border-line bg-surface text-base font-bold leading-none text-soft hover:bg-sunken disabled:opacity-40"
            onClick={() => setZoom((z) => ZOOMS[Math.max(0, ZOOMS.indexOf(z) - 1)])}
            disabled={zoom === ZOOMS[0]}
            aria-label="Zoom out"
          >
            −
          </button>
          <span className="w-11 text-center tabular-nums text-soft">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="h-7 w-7 rounded border border-line bg-surface text-base font-bold leading-none text-soft hover:bg-sunken disabled:opacity-40"
            onClick={() => setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(z) + 1)])}
            disabled={zoom === ZOOMS[ZOOMS.length - 1]}
            aria-label="Zoom in"
          >
            +
          </button>
        </div>
      </div>

      {passages && spots.length > 0 && (
        <button
          type="button"
          key={`p-${passages.nonce}`}
          onClick={() => scrollToPassage(spots[passages.index] ?? spots[0])}
          className="flex shrink-0 animate-flag items-center gap-3 border-b-2 border-ink/20 bg-mark px-4 py-2.5 text-left text-ink"
          title="Scroll back to the highlighted text"
          data-testid="passage-banner"
        >
          <span className="text-2xl leading-none" aria-hidden>
            ✎
          </span>
          <span className="text-xl font-bold">
            {spots.some((sp) => sp.rects) ? "Re-read the highlighted text" : "Re-read this page"}
          </span>
          <span className="ml-auto text-sm font-semibold">
            page{passagePages.length > 1 ? "s" : ""} {passagePages.join(", ")}
          </span>
        </button>
      )}

      {focus && (
        <button
          type="button"
          key={focus.nonce}
          onClick={() => scrollToFocus(currentSpot)}
          className="flex shrink-0 animate-flag items-center gap-3 border-b-2 border-ink/20 bg-flag px-4 py-2.5 text-left text-ink"
          title="Scroll back to this figure"
        >
          <span className="text-2xl leading-none" aria-hidden>
            ☞
          </span>
          <span className="text-xl font-bold">Look at {figureName(focus.label)}</span>
          <span className="ml-auto text-sm font-semibold">page {focusPage ?? focus.page}</span>
        </button>
      )}

      <div ref={scroller} className="relative min-h-0 flex-1 overflow-auto">
        {problem ? (
          <p className="m-6 rounded-md border border-line bg-surface p-4 text-soft">{problem}</p>
        ) : !ready ? (
          <p className="m-6 animate-pulse text-soft">Opening the PDF…</p>
        ) : (
          <div className="flex w-max min-w-full flex-col" style={{ gap: GAP, padding: GAP }}>
            {sizes.map((size, i) => (
              <PdfPage
                key={i}
                doc={doc}
                number={i + 1}
                size={size}
                cssWidth={cssWidth}
                root={root}
                register={register}
                marks={marksFor(i + 1)}
                highlight={focus && focusPage === i + 1 ? { label: focus.label, spot: currentSpot } : null}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
