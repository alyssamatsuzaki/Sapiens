"use client";

import { useRef, useState } from "react";
import { MAX_PDF_BYTES, MAX_PDF_PAGES } from "@/lib/constants";

export default function UploadScreen(props: { error: string | null; onFile: (file: File) => void }) {
  const picker = useRef<HTMLInputElement | null>(null);
  const [over, setOver] = useState(false);

  return (
    <main className="flex min-h-full flex-col items-center justify-center px-6 py-10">
      <div className="w-full max-w-3xl">
        <p className="text-lg font-bold uppercase tracking-[0.25em] text-accent">Prober</p>
        <h1 className="mt-3 font-serif text-5xl leading-tight text-ink">
          Upload a paper. Prober questions you until you understand it.
        </h1>
        <p className="mt-4 text-xl text-soft">
          It never summarizes. It asks one question at a time, corrects you, and goes deeper until you can defend the
          claim, the methods and the figures.
        </p>

        <button
          type="button"
          onClick={() => picker.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const file = e.dataTransfer.files?.[0];
            if (file) props.onFile(file);
          }}
          className={`mt-8 flex w-full flex-col items-center rounded-2xl border-4 border-dashed px-8 py-12 text-center transition-colors ${
            over ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-accent"
          }`}
          data-testid="dropzone"
        >
          <span className="text-2xl font-bold text-ink">Drop a research paper PDF here</span>
          <span className="mt-2 text-lg text-soft">or click to choose a file</span>
          <span className="mt-5 text-sm text-faint">
            Up to {MAX_PDF_BYTES / (1024 * 1024)} MB and {MAX_PDF_PAGES} pages. The paper is sent to the Anthropic API and
            kept only in this server&apos;s memory.
          </span>
        </button>
        <input
          ref={picker}
          type="file"
          accept="application/pdf,.pdf"
          className="sr-only"
          aria-label="Choose a PDF"
          data-testid="file-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) props.onFile(file);
          }}
        />

        {props.error && (
          <p className="mt-5 rounded-lg border-2 border-wrong bg-wrong-soft px-4 py-3 text-lg font-semibold text-ink" role="alert">
            {props.error}
          </p>
        )}
      </div>
    </main>
  );
}
