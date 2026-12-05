// Session state lives in server memory, keyed by session id. The PDF itself is written
// to the OS temp directory. Nothing is persisted: restarting the server ends all sessions.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Benchmark, Question, TurnRecord, UserLevel } from "../types";
import type { ProgressMap } from "../engine/rules";
import { ProberError } from "./errors";

export interface Session {
  id: string;
  createdAt: number;
  pdfPath: string;
  paperTitle: string;
  pageCount: number;
  benchmarks: Benchmark[];
  /** Serialized once so every turn sends byte-identical text and reuses the prompt cache. */
  mapBlock: string;
  progress: ProgressMap;
  turns: TurnRecord[];
  currentQuestion: Question | null;
  userLevel: UserLevel | null;
  done: boolean;
  gaveUp: boolean;
  busy: boolean;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// globalThis keeps one store across route bundles and dev-server hot reloads.
const globalStore = globalThis as typeof globalThis & { __proberSessions?: Map<string, Session> };
const sessions: Map<string, Session> = (globalStore.__proberSessions ??= new Map());

export function pdfDir(): string {
  return path.join(os.tmpdir(), "prober-sessions");
}

export async function writePdf(id: string, bytes: Uint8Array): Promise<string> {
  await mkdir(pdfDir(), { recursive: true });
  const file = path.join(pdfDir(), `${id}.pdf`);
  await writeFile(file, bytes);
  return file;
}

export async function readPdfBase64(session: Session): Promise<string> {
  try {
    return (await readFile(session.pdfPath)).toString("base64");
  } catch {
    throw new ProberError("pdf_missing", "The uploaded PDF is no longer on disk. Upload the paper again.", 410);
  }
}

export async function removePdf(file: string): Promise<void> {
  await rm(file, { force: true });
}

export function saveSession(session: Session): void {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.createdAt > SESSION_TTL_MS) {
      sessions.delete(id);
      void removePdf(s.pdfPath);
    }
  }
  sessions.set(session.id, session);
}

export function getSession(id: string): Session {
  const session = UUID_RE.test(id) ? sessions.get(id) : undefined;
  if (!session) {
    throw new ProberError("session_not_found", "This session no longer exists (the server was restarted). Upload the paper again.", 404);
  }
  return session;
}
