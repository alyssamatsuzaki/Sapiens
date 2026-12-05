"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFailure, ingest, sendTurn, type TurnPayload } from "@/lib/client/api";
import { openPdf } from "@/lib/client/pdf";
import { MAX_PDF_BYTES, MAX_PDF_PAGES } from "@/lib/constants";
import type { FigureRef, Passage, PublicMap, PublicQuestion, Report, UserLevel } from "@/lib/types";
import ChatPane, { type ThreadItem } from "./ChatPane";
import MapPane from "./MapPane";
import PdfPane, { type FigureFocus, type PassageFocus } from "./PdfPane";
import ReportScreen from "./ReportScreen";
import UploadScreen from "./UploadScreen";

type Phase = "upload" | "reading" | "dialogue";

const READING_STEPS = [
  "Reading the paper…",
  "Finding the central claim…",
  "Studying the figures and their axes…",
  "Working out what you would need to know…",
  "Writing questions it will not show you yet…",
];

const MB = 1024 * 1024;

function message(err: unknown): string {
  return err instanceof ApiFailure ? err.message : "Something went wrong in the browser. Try again.";
}

export default function ProberApp() {
  const [phase, setPhase] = useState<Phase>("upload");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [pdfProblem, setPdfProblem] = useState<string | null>(null);
  const [readingStep, setReadingStep] = useState(0);
  const [seconds, setSeconds] = useState(0);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [paperTitle, setPaperTitle] = useState("");
  const [map, setMap] = useState<PublicMap | null>(null);
  const [thread, setThread] = useState<ThreadItem[]>([]);
  const [question, setQuestion] = useState<PublicQuestion | null>(null);
  const [userLevel, setUserLevel] = useState<UserLevel | null>(null);
  const [turns, setTurns] = useState(0);
  const [thinking, setThinking] = useState(false);
  const [turnError, setTurnError] = useState<string | null>(null);
  const [failed, setFailed] = useState<TurnPayload | null>(null);
  const [focus, setFocus] = useState<FigureFocus | null>(null);
  const [passages, setPassages] = useState<PassageFocus | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [showReport, setShowReport] = useState(false);

  const nonce = useRef(0);
  const run = useRef(0);
  const docRef = useRef<PDFDocumentProxy | null>(null);

  const showFigure = useCallback((f: FigureRef | null, scroll = true) => {
    setFocus(f ? { page: f.page, label: f.label, nonce: ++nonce.current, scroll } : null);
  }, []);

  const showPassages = useCallback((items: Passage[], index = 0) => {
    setPassages(items.length > 0 ? { items, index, nonce: ++nonce.current } : null);
  }, []);

  // Cosmetic progress while the paper is read: one model call, typically under a minute.
  useEffect(() => {
    if (phase !== "reading") return;
    const started = Date.now();
    const timer = setInterval(() => {
      const s = Math.floor((Date.now() - started) / 1000);
      setSeconds(s);
      setReadingStep(Math.min(READING_STEPS.length - 1, Math.floor(s / 7)));
    }, 500);
    return () => clearInterval(timer);
  }, [phase]);

  const reset = useCallback((error: string | null = null) => {
    run.current++;
    void docRef.current?.loadingTask.destroy();
    docRef.current = null;
    setDoc(null);
    setPhase("upload");
    setUploadError(error);
    setPdfProblem(null);
    setSessionId(null);
    setMap(null);
    setThread([]);
    setQuestion(null);
    setUserLevel(null);
    setTurns(0);
    setThinking(false);
    setTurnError(null);
    setFailed(null);
    setFocus(null);
    setPassages(null);
    setReport(null);
    setShowReport(false);
    setSeconds(0);
    setReadingStep(0);
  }, []);

  const start = useCallback(
    async (file: File) => {
      const looksPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      if (!looksPdf) return setUploadError("That file is not a PDF. Upload the paper as a .pdf file.");
      if (file.size > MAX_PDF_BYTES) {
        return setUploadError(`This PDF is ${(file.size / MB).toFixed(1)} MB. The limit is ${MAX_PDF_BYTES / MB} MB.`);
      }

      const mine = ++run.current;
      setUploadError(null);
      setFileName(file.name);
      setPaperTitle(file.name.replace(/\.pdf$/i, ""));
      setSeconds(0);
      setReadingStep(0);
      setPhase("reading");

      // Open the PDF in the browser first: the reader sees the paper at once, and the
      // page count lets us refuse an over-long paper before uploading it.
      let pages: number | null = null;
      try {
        const opened = await openPdf(new Uint8Array(await file.arrayBuffer()));
        if (run.current !== mine) return void opened.loadingTask.destroy();
        docRef.current = opened;
        setDoc(opened);
        pages = opened.numPages;
      } catch {
        if (run.current !== mine) return;
        setPdfProblem("This browser could not display the PDF. The dialogue still works; keep the paper open in another window.");
      }
      if (pages !== null && pages > MAX_PDF_PAGES) {
        return reset(`This PDF has ${pages} pages. The limit is ${MAX_PDF_PAGES} pages.`);
      }

      try {
        const res = await ingest(file, pages);
        if (run.current !== mine) return;
        setSessionId(res.session_id);
        setPaperTitle(res.paper_title);
        setMap(res.map);
        setQuestion(res.question);
        setThread([{ kind: "opening", question: res.question }]);
        setPhase("dialogue");
      } catch (err) {
        if (run.current !== mine) return;
        reset(message(err));
      }
    },
    [reset],
  );

  const submit = useCallback(
    async (payload: TurnPayload, isRetry = false) => {
      if (!sessionId || thinking) return;
      const mine = run.current;
      setTurnError(null);
      setFailed(null);
      if (!isRetry && !payload.give_up) {
        setThread((t) => [...t, { kind: "user", text: payload.idk ? "I don't know" : (payload.answer ?? ""), idk: payload.idk === true }]);
      }
      setThinking(true);
      try {
        const res = await sendTurn(sessionId, payload);
        if (run.current !== mine) return;
        setMap(res.map);
        if (res.turn) {
          const turn = res.turn;
          setThread((t) => [...t, { kind: "agent", turn }]);
          setTurns(turn.n);
          setUserLevel(turn.estimated_user_level);
          setQuestion(turn.next_question);
          // After a missed answer the paper scrolls to the text to re-read. The next
          // question's figure is still flagged, one click away.
          showPassages(turn.look_at);
          showFigure(turn.next_question?.figure_ref ?? null, turn.look_at.length === 0);
        }
        if (res.report) {
          setReport(res.report);
          setQuestion(null);
          setFocus(null);
          setShowReport(true);
        }
      } catch (err) {
        if (run.current !== mine) return;
        setTurnError(message(err));
        setFailed(payload);
      } finally {
        if (run.current === mine) setThinking(false);
      }
    },
    [sessionId, thinking, showFigure, showPassages],
  );

  if (phase === "upload") return <UploadScreen error={uploadError} onFile={start} />;

  const reading = phase === "reading";
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-4 border-b border-line bg-ink px-5 text-white">
        <span className="text-lg font-bold uppercase tracking-[0.25em]">Prober</span>
        <span className="min-w-0 flex-1 truncate text-lg text-white/85" title={paperTitle}>
          {paperTitle}
        </span>
        {userLevel && (
          <span className="rounded-full border border-white/40 px-3 py-0.5 text-sm font-semibold" title="Prober's estimate of your level, from your answers">
            Pitched at: {userLevel}
          </span>
        )}
        {!reading && <span className="text-sm font-semibold tabular-nums text-white/85">Turn {turns + (report ? 0 : 1)}</span>}
        {report && (
          <button type="button" onClick={() => setShowReport(true)} className="rounded-md bg-white px-3 py-1 text-sm font-bold text-ink">
            Report
          </button>
        )}
        <button
          type="button"
          onClick={() => reset()}
          className="rounded-md border border-white/40 px-3 py-1 text-sm font-semibold text-white/90 hover:bg-white/10"
        >
          New paper
        </button>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(17rem,0.5fr)]">
        <PdfPane doc={doc} fileName={fileName} problem={pdfProblem} focus={focus} passages={passages} />
        <ChatPane
          thread={thread}
          map={map}
          thinking={thinking}
          readingLabel={reading ? `${READING_STEPS[readingStep]} ${seconds}s` : null}
          error={turnError}
          canRetry={failed !== null}
          ended={report !== null}
          onSend={(answer) => void submit({ answer })}
          onIdk={() => void submit({ idk: true })}
          onGiveUp={() => void submit({ give_up: true })}
          onRetry={() => failed && void submit(failed, true)}
          onShowFigure={showFigure}
          onShowPassages={showPassages}
          onOpenReport={() => setShowReport(true)}
        />
        <MapPane map={map} askingId={question?.benchmark_id ?? null} />
      </div>

      {report && showReport && <ReportScreen report={report} onBack={() => setShowReport(false)} onRestart={() => reset()} />}
    </div>
  );
}
