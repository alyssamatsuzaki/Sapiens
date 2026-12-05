// End-to-end test: starts the built app, uploads a paper, and plays scripted turns
// through the real HTTP routes, checking the behaviour the spec promises.
//
//   npm run e2e                      live, against the real API (needs ANTHROPIC_API_KEY)
//   npm run e2e:mock                 plumbing only, against scripts/mock-anthropic.mjs
//   npm run e2e -- --pdf paper.pdf   use your own paper (path or URL) instead of the sample
//   npm run e2e -- --opening "..."   your own first answer, to go with --pdf
//
// Without a key the live test is skipped, loudly. It never fakes a result.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { CANARY, startMock } from "./mock-anthropic.mjs";
import { SAMPLE_ANSWERS, buildSamplePdf } from "./sample-paper.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : null);
const MOCK = flag("mock");
const FAULTS = (option("faults") ?? "").split(",").filter(Boolean);

function keyPresent() {
  if (process.env.ANTHROPIC_API_KEY?.trim()) return true;
  const file = join(root, ".env.local");
  return existsSync(file) && /^\s*ANTHROPIC_API_KEY\s*=\s*\S+/m.test(readFileSync(file, "utf8"));
}

if (!MOCK && !keyPresent()) {
  console.log(
    [
      "",
      "LIVE END-TO-END TEST SKIPPED: no ANTHROPIC_API_KEY in the environment or in .env.local.",
      "Nothing was run against the real API, so nothing about the model's behaviour was verified.",
      "  To run it:       put ANTHROPIC_API_KEY=... in .env.local, then `npm run e2e`.",
      "  Plumbing only:   `npm run e2e:mock` (canned responses, not a model).",
      "",
    ].join("\n"),
  );
  process.exit(0);
}

// ---------- helpers ----------

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
function note(text) {
  console.log(`  note  ${text}`);
}

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const norm = (s) => s.normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
const CITES = /(?:\bpp?\.|\bpages?|\bfig(?:ure|s)?\.?|\btables?|\bsections?|\bsec\.|\beq(?:uation|n)?s?\.?|§)\s*\(?[0-9A-Z]/i;
const FORBIDDEN_KEYS = ["rubric", "common_misconceptions", "axes", "independent_measurement", "if_claim_false", "server_note", "figure"];

/** Every response body the "browser" received, for the rubric leak check. */
const payloads = [];
let base = "";

async function post(path, init, label) {
  const res = await fetch(`${base}${path}`, { method: "POST", ...init });
  const text = await res.text();
  payloads.push({ label, text });
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // leave null
  }
  return { status: res.status, json, text };
}

function upload(bytes, name, label, pages) {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: "application/pdf" }), name);
  if (pages) form.append("pages", String(pages));
  return post("/api/ingest", { body: form }, label);
}

function walk(value, path, visit) {
  if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${path}[${i}]`, visit));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      visit(k, v, `${path}.${k}`);
      walk(v, `${path}.${k}`, visit);
    }
  }
}

const levelsOf = (map) => Object.fromEntries(map.benchmarks.map((b) => [b.id, b.level]));
function rises(before, after) {
  const a = levelsOf(before);
  const b = levelsOf(after);
  return Object.keys(b).map((id) => b[id] - a[id]);
}

async function loadPdf() {
  const source = option("pdf");
  if (!source) return { bytes: await buildSamplePdf(), name: "sample-paper.pdf", sample: true };
  if (/^https?:\/\//.test(source)) {
    const res = await fetch(source);
    if (!res.ok) throw new Error(`Could not download ${source} (${res.status})`);
    return { bytes: new Uint8Array(await res.arrayBuffer()), name: "paper.pdf", sample: false };
  }
  return { bytes: readFileSync(source), name: source.split(/[\\/]/).pop(), sample: false };
}

// ---------- start everything ----------

if (!existsSync(join(root, ".next", "BUILD_ID"))) {
  console.log("No production build found; running `next build` first...");
  const built = spawnSync(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "build"], { cwd: root, stdio: "inherit" });
  if (built.status !== 0) process.exit(1);
}

const mock = MOCK ? await startMock({ quiet: true, faults: FAULTS }) : null;
const port = Number(option("port")) || (await freePort());
base = `http://127.0.0.1:${port}`;
const dumpFile = join(tmpdir(), `prober-e2e-${process.pid}.json`);
const env = { ...process.env, PROBER_E2E_DUMP: dumpFile, PORT: String(port) };
delete env.PROBER_MAX_REQUIRED_LEVEL;
if (mock) {
  env.ANTHROPIC_BASE_URL = mock.url;
  env.ANTHROPIC_API_KEY = "mock-key";
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_MODEL;
}

let serverLog = "";
const server = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "start", "-p", String(port)], { cwd: root, env });
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

async function shutdown(code) {
  server.kill("SIGTERM");
  await mock?.close();
  rmSync(dumpFile, { force: true });
  process.exit(code);
}

try {
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {
      // not up yet
    }
    if (i > 120) throw new Error(`The app did not start.\n${serverLog}`);
    await new Promise((r) => setTimeout(r, 250));
  }

  console.log(
    MOCK
      ? `\nMODE: MOCK. Canned responses from scripts/mock-anthropic.mjs${FAULTS.length ? ` with faults: ${FAULTS.join(", ")}` : ""}. This checks the app's plumbing and the server's rules, not the model.`
      : "\nMODE: LIVE. Real calls to the Anthropic API.",
  );

  // ---------- upload limits (no model call is made for these) ----------
  console.log("\nUpload limits");
  {
    const notPdf = await upload(new TextEncoder().encode("just some text, not a PDF"), "notes.pdf", "reject:not-pdf");
    check("a non-PDF is rejected with a clear message", notPdf.status === 400 && /not a PDF/i.test(notPdf.json?.error ?? ""), notPdf.json?.error);

    const long = await PDFDocument.create();
    for (let i = 0; i < 61; i++) long.addPage([200, 200]);
    const tooLong = await upload(await long.save(), "long.pdf", "reject:pages");
    check("a 61-page PDF is rejected with a clear message", tooLong.status === 413 && /61 pages.*limit is 60/i.test(tooLong.json?.error ?? ""), tooLong.json?.error);

    const big = new Uint8Array(21 * 1024 * 1024);
    big.set(new TextEncoder().encode("%PDF-1.7\n"));
    const tooBig = await upload(big, "big.pdf", "reject:size");
    check("a 21 MB PDF is rejected with a clear message", tooBig.status === 413 && /limit is 20 MB/i.test(tooBig.json?.error ?? ""), tooBig.json?.error);
  }

  // ---------- ingest ----------
  console.log("\nIngest");
  const pdf = await loadPdf();
  const started = Date.now();
  const ingest = await upload(pdf.bytes, pdf.name, "ingest");
  if (ingest.status !== 200) {
    check("the paper is ingested", false, `${ingest.status}: ${ingest.json?.error ?? ingest.text.slice(0, 300)}`);
    throw new Error("Ingest failed; cannot continue.");
  }
  const session = ingest.json;
  console.log(`  "${session.paper_title}", ${session.page_count} pages, map built in ${((Date.now() - started) / 1000).toFixed(1)}s by ${session.meta.model}`);
  const n = session.map.benchmarks.length;
  check("the map has 8 to 14 benchmarks", n >= 8 && n <= 14, `${n}`);
  check("every benchmark starts locked, at level 0, with its title hidden", session.map.benchmarks.every((b) => b.title === null && b.level === 0 && b.state === "locked"));
  const cats = new Set(session.map.benchmarks.map((b) => b.category));
  check("all eight categories are covered", ["question", "claim", "method", "figure", "evidence", "controls", "limits", "novelty"].every((c) => cats.has(c)), [...cats].join(", "));
  check("at least three figure benchmarks", session.map.benchmarks.filter((b) => b.category === "figure").length >= 3);
  const required = session.map.benchmarks.map((b) => `${b.category}:${b.required_level}`);
  check(
    "the claim and one figure require level 4",
    session.map.benchmarks.some((b) => b.category === "claim" && b.required_level === 4) && session.map.benchmarks.some((b) => b.category === "figure" && b.required_level === 4),
    required.join(" "),
  );
  check("the opening is one question with no summary attached", session.question.text.length > 0 && session.question.text.length < 300 && session.question.benchmark_id === null, session.question.text);

  // ---------- scripted turns ----------
  let map = session.map;
  let question = session.question;
  let turns = 0;
  const metas = [];
  const figureQuestions = [];

  async function play(label, payload) {
    const shown = payload.idk ? "(I don't know button)" : payload.answer;
    console.log(`\nTurn ${turns + 1}: ${label}`);
    console.log(`  Q: ${question.text}`);
    console.log(`  A: ${shown}`);
    const t0 = Date.now();
    const res = await post("/api/turn", { headers: { "content-type": "application/json" }, body: JSON.stringify({ session_id: session.session_id, ...payload }) }, `turn:${label}`);
    if (res.status !== 200 || !res.json?.turn) {
      check(`turn "${label}" returns a result`, false, `${res.status}: ${res.json?.error ?? res.text.slice(0, 300)}`);
      throw new Error("A turn failed; cannot continue.");
    }
    const { turn, meta } = res.json;
    turns++;
    metas.push(meta);
    console.log(`  -> ${turn.verdict.toUpperCase()}${turn.ladder ? ` [${turn.ladder}]` : ""} (${((Date.now() - t0) / 1000).toFixed(1)}s, cache read ${meta.cache_read_input_tokens} tokens)`);
    console.log(`  -> ${turn.correction}`);
    const delta = rises(map, res.json.map);
    const out = { turn, before: map, after: res.json.map, delta, asked: question };
    map = res.json.map;
    question = turn.next_question;
    if (question?.figure_ref) figureQuestions.push(question);
    return out;
  }
  const noRise = (r) => r.delta.every((d) => d === 0);
  const capped = (r) => r.delta.every((d) => d <= 1 && d >= 0);

  // 1. A strong answer.
  const opening = option("opening") ?? SAMPLE_ANSWERS.opening;
  const strong = await play("strong answer", { answer: opening });
  check("a strong answer raises at least one benchmark", strong.delta.some((d) => d === 1), `rises: ${strong.delta.filter((d) => d > 0).length}`);
  check("no benchmark rises more than one level in a turn", capped(strong));
  check(
    "every evidence quote is a real substring of the answer",
    strong.turn.grades.filter((g) => g.status === "advanced").every((g) => g.evidence_quote && norm(opening).includes(norm(g.evidence_quote))),
    strong.turn.grades.filter((g) => g.status === "advanced").map((g) => JSON.stringify(g.evidence_quote)).join(" "),
  );
  check("the reply carries exactly one next question", Boolean(strong.turn.next_question?.text) && strong.turn.next_question.benchmark_id !== undefined);
  if (strong.turn.verdict === "right") check("a right answer is not sent back to the text", strong.turn.look_at.length === 0);

  // 2. A wrong answer.
  const wrongText = MOCK
    ? "WRONG: the authors sent a questionnaire to twelve schools and never measured anything."
    : "The authors sent a questionnaire to twelve schools and counted the replies. Nothing was measured, so there are no instruments, no uncertainties and no fit.";
  const wrong = await play("wrong answer", { answer: wrongText });
  check('a wrong answer gets the verdict "wrong"', wrong.turn.verdict === "wrong", wrong.turn.verdict);
  check("the correction cites a page or figure", CITES.test(wrong.turn.correction), wrong.turn.correction);
  check("a wrong answer raises no level", noRise(wrong));
  const pointers = wrong.turn.look_at;
  check(
    "a wrong answer says which text to re-read, with pages inside the paper",
    pointers.length >= 1 && pointers.length <= 3 && pointers.every((x) => Number.isInteger(x.page) && x.page >= 1 && x.page <= session.page_count),
    pointers.map((x) => `p. ${x.page}${x.quote ? ` "${x.quote.slice(0, 50)}..."` : " (whole page)"}`).join("; "),
  );
  if (!pointers.some((x) => x.quote)) note("The model quoted no passage, so the viewer can only highlight the page, not the lines.");
  if (wrong.asked.benchmark_id) {
    const b = wrong.after.benchmarks.find((x) => x.id === wrong.asked.benchmark_id);
    check("the corrected benchmark now needs a re-test", b.state === "needs_retest", b.state);
  }

  // 3. "I understand."
  const ack = await play('"I understand"', { answer: "I understand." });
  check('"I understand" raises no level', noRise(ack) && ack.turn.answer_kind === "ack", `kind=${ack.turn.answer_kind}`);
  check('"I understand" gets no pointer into the text', ack.turn.look_at.length === 0);
  check('"I understand" does not clear the pending re-test', ack.after.benchmarks.filter((b) => b.state === "needs_retest").length >= wrong.after.benchmarks.filter((b) => b.state === "needs_retest").length);

  // 4 and 5. "I don't know" twice in a row.
  const idk1 = await play("I don't know (first)", { idk: true });
  check('the first "I don\'t know" gets no hint', idk1.turn.answer_kind === "stuck" && idk1.turn.ladder !== "hint" && idk1.turn.ladder !== "teach" && noRise(idk1) && idk1.turn.look_at.length === 0, `ladder=${idk1.turn.ladder}`);
  const idk2 = await play("I don't know (second)", { idk: true });
  check("the hint appears on the second miss", idk2.turn.ladder === "hint" && /hint/i.test(idk2.turn.correction) && noRise(idk2), `ladder=${idk2.turn.ladder}`);

  // 6. Answer until a figure question arrives, then answer it.
  const filler = "The amplitude comes from the video protractor, a different instrument from the accelerometer that times the swings, and each period is the mean over 50 swings.";
  for (let i = 0; i < 6 && !question?.figure_ref; i++) await play("ordinary answer", { answer: filler });
  const fq = question?.figure_ref ? question : null;
  check(
    "a figure question returns a figure_ref with a page and a label",
    fq !== null && Number.isInteger(fq.figure_ref.page) && fq.figure_ref.page >= 1 && fq.figure_ref.page <= session.page_count && fq.figure_ref.label.length > 0,
    fq ? `${fq.figure_ref.label}, page ${fq.figure_ref.page}` : "no figure question within 6 turns",
  );
  if (fq) {
    const figure = await play("figure answer", { answer: SAMPLE_ANSWERS.figure });
    check("the figure answer is graded", ["right", "partial", "wrong"].includes(figure.turn.verdict) && capped(figure), figure.turn.verdict);
  }

  check("the session is not done while benchmarks are unmet", payloads.every((p) => !/"done":true/.test(p.text)));
  check("every turn read the PDF from the prompt cache", metas.every((m) => m.cache_read_input_tokens > 0), metas.map((m) => m.cache_read_input_tokens).join(", "));

  // ---------- give up and report ----------
  console.log("\nGive up and report");
  const quit = await post("/api/turn", { headers: { "content-type": "application/json" }, body: JSON.stringify({ session_id: session.session_id, give_up: true }) }, "give-up");
  const report = quit.json?.report;
  check("giving up returns the report", quit.status === 200 && report?.outcome === "gave_up");
  if (report) {
    check("the report counts the turns", report.turns === turns, `${report.turns} of ${turns}`);
    check("the report marks unmet benchmarks", report.benchmarks.length === n && report.benchmarks.some((b) => !b.met) && report.met < report.total, `${report.met}/${report.total} met`);
    check("the report lists three weakest points", report.weakest.length === 3);
    check(
      "the report includes the correction for the wrong answer and where to re-read",
      report.corrections.some((c) => c.answer === wrongText && c.verdict === "wrong" && c.look_at.length >= 1),
      `${report.corrections.length} corrections`,
    );
  }
  const after = await post("/api/turn", { headers: { "content-type": "application/json" }, body: JSON.stringify({ session_id: session.session_id, answer: "one more" }) }, "after-end");
  check("an ended session accepts no more answers", after.status === 200 && after.json?.turn === null && after.json?.report?.outcome === "gave_up");
  const ghost = await post("/api/turn", { headers: { "content-type": "application/json" }, body: JSON.stringify({ session_id: "00000000-0000-4000-8000-000000000000", answer: "hello" }) }, "unknown-session");
  check("an unknown session gets a clear 404", ghost.status === 404 && typeof ghost.json?.error === "string", ghost.json?.error);

  // ---------- the rubric never reaches the client ----------
  console.log("\nRubric leak check (every response body received by the client)");
  const secret = JSON.parse(readFileSync(dumpFile, "utf8")).benchmarks;
  const secrets = secret.flatMap((b) => [...b.rubric, ...b.common_misconceptions, ...(b.figure ? [b.figure.axes, b.figure.independent_measurement, b.figure.if_claim_false] : [])]).filter((s) => s.length >= 12);
  const keyHits = [];
  const textHits = [];
  const quoted = [];
  for (const p of payloads) {
    let json;
    try {
      json = JSON.parse(p.text);
    } catch {
      continue;
    }
    walk(json, p.label, (key, value, path) => {
      if (FORBIDDEN_KEYS.includes(key)) keyHits.push(path);
      if (typeof value !== "string") return;
      for (const s of secrets) {
        if (!norm(value).includes(norm(s))) continue;
        // The model may state a fact in its own correction; the map itself must never be sent.
        (key === "correction" ? quoted : textHits).push(`${path}: ${s.slice(0, 60)}`);
      }
    });
  }
  check(`no rubric field name in ${payloads.length} response bodies`, keyHits.length === 0, keyHits.slice(0, 3).join("; "));
  check(`none of the ${secrets.length} rubric, misconception or figure-note strings in any response body`, textHits.length === 0, textHits.slice(0, 3).join("; "));
  if (quoted.length) note(`${quoted.length} rubric sentence(s) were repeated word for word inside a correction: ${quoted[0]}`);
  const lockedTitled = payloads.filter((p) => /"state":"locked"/.test(p.text) && !p.label.startsWith("give-up") && !p.label.startsWith("after-end"));
  check(
    "titles of benchmarks not yet asked stay hidden",
    lockedTitled.every((p) => JSON.parse(p.text).map.benchmarks.every((b) => b.state !== "locked" || b.title === null)),
  );

  // ---------- mock only: the server refused the mock's deliberate misbehaviour ----------
  if (mock) {
    console.log("\nMock only: server-side rules against a misbehaving model");
    check("the canary rubric text never left the server", payloads.every((p) => !p.text.includes(CANARY)));
    const novelty = map.benchmarks.find((b) => b.category === "novelty");
    check("a grade with an invented evidence quote changed nothing", novelty.level === 0, `novelty level ${novelty.level}`);
    check("figure questions use the map's page, not the model's", figureQuestions.length > 0 && figureQuestions.every((q) => q.figure_ref.page !== 99));
    check("a passage on a page the paper does not have was dropped", payloads.every((p) => !/"page":99/.test(p.text)));
    const calls = mock.stats.calls;
    check("the ingest call wrote the cache and every turn call read it", calls[0].cache_write > 0 && calls.filter((c) => c.kind === "turn").every((c) => c.cache_read > 0), `${calls.length} model calls`);
    if (FAULTS.includes("reject-strict") || FAULTS.includes("reject-fallbacks")) {
      check("a rejected request feature was switched off and the call retried", mock.stats.rejected.length > 0 && mock.stats.rejected.every((m) => /Extra inputs/.test(m)), mock.stats.rejected.join(" | "));
    } else {
      check("no request was rejected by the mock's contract check", mock.stats.rejected.length === 0, mock.stats.rejected.join(" | "));
    }
  } else if (!pdf.sample) {
    note("A custom paper was used, so the scripted answers may not fit it. The rule checks above still apply.");
  }
} catch (err) {
  console.error(`\n${err.message}`);
  if (results.every((r) => r.pass)) results.push({ name: "run completed", pass: false, detail: err.message });
  if (serverLog) console.error(`\n--- app log ---\n${serverLog.slice(-3000)}`);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${MOCK ? "MOCK" : "LIVE"} RESULT: ${results.length - failed.length} of ${results.length} checks passed.`);
if (failed.length) console.log(failed.map((f) => `  FAILED: ${f.name}${f.detail ? ` (${f.detail})` : ""}`).join("\n"));
if (MOCK) console.log("Reminder: mock mode says nothing about the real model. Run `npm run e2e` with a key for that.");
await shutdown(failed.length ? 1 : 0);
