# Prober

Reading a paper feels like understanding it. Prober checks. You upload a research paper as a PDF, and an AI examiner questions you about it one question at a time: what the paper asks, what it claims, how the method works, what each figure shows, what would prove it wrong. It grades every answer against a hidden map of the paper, corrects you in a sentence or two with a page reference, points you to the passages you should re-read (and highlights them in the PDF), and then goes one level deeper. It never summarizes the paper for you. The session ends only when you have shown, in your own words, that you understand every part of it.

## Setup

You need Node 20.9 or newer and an Anthropic API key.

```bash
npm install
```

```bash
cp .env.example .env.local
```

Open `.env.local`, paste your key after `ANTHROPIC_API_KEY=`, then:

```bash
npm run dev
```

Go to http://localhost:3000 and drop in a PDF (up to 20 MB and 60 pages).

## 90-second demo script

Do this before you present: start the app, upload the paper, and wait for the first question. Reading the paper is the slowest step, and you do not want to spend your 90 seconds on it. Rehearse once with your key so you know how long a turn takes. If turns feel slow on stage, set `PROBER_EFFORT=low` in `.env.local` and restart.

| Time | Do | Say |
| --- | --- | --- |
| 0:00 | Show the three panes: paper, questions, map. | "Reading a paper feels like understanding it. Prober checks. It never summarizes. It asks." |
| 0:10 | Type a solid answer to "Tell me what you already know about this paper." Press Enter. | "It built a hidden map of what understanding this paper means. Every answer is graded against it. Watch the bars on the right." |
| 0:30 | Answer the next question wrong on purpose. | "Wrong answer: a red verdict, a two-sentence correction with the page, and the exact passage to re-read, highlighted in the paper." |
| 0:50 | Type `I understand.` and press Enter. | "Saying you understand is not evidence. Nothing moves." |
| 1:00 | Press **I don't know** twice. | "First it rephrases. Second time, one hint. Third time it teaches the point, then tests it again later in different words." |
| 1:15 | When a figure question arrives, point at the left pane. | "Figure questions jump the paper to the figure. You have to read the axes." |
| 1:25 | Press **Give up on this session**, confirm, then **Copy report**. | "The session only ends when every bar is full. The report lists each correction and your three weakest points." |

To show the "You understand this paper." screen live, set `PROBER_MAX_REQUIRED_LEVEL=1` in `.env.local` and restart. Every benchmark then needs only one good answer, so a session finishes in about ten turns. With the full levels, expect 25 or more.

## How it works

1. **Ingest** (`POST /api/ingest`). The PDF goes to Claude once as a document block. The model returns a structured understanding map: 8 to 14 benchmarks covering the question, the claim, each major method, the key figures, evidence, controls, limits and novelty. Each benchmark has a rubric, common misconceptions, page references and a required level (1 recall, 2 explain, 3 apply, 4 critique). The claim and one figure require level 4.
2. **Turn** (`POST /api/turn`). One model call per answer. The model returns grades with a quote from your answer as evidence, a verdict, a correction, passages to re-read, and the next question.
3. **The server keeps score, not the model.** Pure functions in `src/lib/engine/rules.ts` decide what counts:
   - an evidence quote must be a real substring of your answer, or the grade is thrown out
   - a benchmark rises at most one level per turn
   - "I understand" and restating the correction never raise a level
   - a corrected or taught benchmark must be passed again with a differently worded question, on a later turn
   - "I don't know" walks a ladder: rephrase, then one hint, then teach
   - the session is done only when every benchmark is at its required level with no re-test pending
4. **The rubric stays on the server.** The browser receives titles, levels and states. Titles of benchmarks you have not been asked about are hidden.
5. **Prompt caching.** Every request starts with the same system prompt, tools and PDF block, so the paper is read from the cache on each turn (one-hour lifetime).

## Configuration

All optional except the key. Set these in `.env.local`.

| Variable | Default | What it does |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | none | Required. |
| `ANTHROPIC_MODEL` | `claude-opus-5-5` | Model used for reading and grading. |
| `PROBER_EFFORT` | `medium` | `low`, `medium`, `high`, `xhigh`, `max`, or `off`. Lower is faster. |
| `PROBER_SPEED` | unset | `fast` asks for faster output on models that support it. |
| `PROBER_FALLBACKS` | on | `off` disables the API's retry on another model when a paper is declined. |
| `PROBER_MAX_REQUIRED_LEVEL` | unset | `1`, `2` or `3` caps required levels for a short demo. |

If the API rejects an optional request feature (for example an older model that has no adaptive thinking), the server turns that one feature off, logs a line, and retries.

## Tests

```bash
npm test
```

Unit tests for the rules: the done rule, the one-level cap, the evidence-substring check, the re-test requirement, the hint ladder, citations, and passage matching.

```bash
npm run e2e
```

The live end-to-end test. It builds a sample paper, uploads it through the real routes, and plays scripted turns (a strong answer, a wrong one, "I understand", "I don't know" twice, a figure answer). It checks that the wrong answer is corrected with a page reference and passages to re-read, that "I understand" raises nothing, that the second miss gets a hint, that figure questions carry a figure reference, and that no rubric text appears in anything the browser receives. It needs a key. Without one it says so and skips; it does not fake a result. Use your own paper with `npm run e2e -- --pdf path-or-url.pdf --opening "your first answer"`.

```bash
npm run e2e:mock
```

The same script against `scripts/mock-anthropic.mjs`, a stand-in server with canned responses. This tests the plumbing and the server's rules. It says nothing about how the real model behaves.

### Rehearsing without a key

```bash
node scripts/sample-paper.mjs sample-paper.pdf
```

```bash
node scripts/mock-anthropic.mjs
```

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:8787 ANTHROPIC_API_KEY=mock npm run dev
```

Upload `sample-paper.pdf`. The mock grades by keyword: an answer containing `WRONG` is wrong, `PARTIAL` is partly right, anything else is right. The sample paper is synthetic and says so on every page.

## Assumptions

- One reader, one paper, one browser tab. No accounts and no history.
- Sessions live in the server's memory, and the PDF sits in the OS temp directory. Restarting the server ends every session. Sessions expire after 12 hours.
- The model's reading of the paper is the reference. If its map of the paper is wrong, the grading is wrong in the same way.
- The PDF has a text layer. Figure captions and highlighted passages are found by text search. With a scanned PDF the questions still work, but the viewer marks the whole page instead of the exact lines.
- Figures are labelled in the usual way ("Figure 2", "Fig. 2").
- A wide screen (1280 px or more). There is no mobile layout.
- "Understands" means every benchmark reached its required level under the rules above. It is a strict bar, and a full session is long.
- The key's owner pays for each call. The PDF travels with every turn but is billed at the cached rate after the first.

## Where this departs from the brief

- **Structured output.** Current models reject forced `tool_choice`, so each call uses strict tool schemas with `tool_choice: auto`, validates the result with zod, and retries once if the model answered in prose or sent something invalid.
- **Streaming.** Model calls are streamed and only the final message is used. This avoids request timeouts while the model reads a long paper.
- **Re-read passages.** Added on request: after a missed answer, a hint or a taught point, the response carries up to three passages (page plus an exact quote), listed in the chat and highlighted in the PDF. If a quote cannot be found on the page, the page itself is marked.
- **Server-enforced hint ladder.** The server, not the model, counts misses and decides when to rephrase, hint or teach.
- **Guaranteed page reference.** If the model's correction of a missed answer cites no page, figure, table or section, the server appends one from the benchmark.
- **Neutral chips for non-answers.** "I don't know" shows "No answer" and "I understand" shows "Not evidence", in grey. Red is reserved for answers that were wrong.
- **Refusal fallback is on by default.** If a safety check declines a paper, the API retries on the model Anthropic recommends. Turn it off with `PROBER_FALLBACKS=off`.
- **One-hour cache lifetime** instead of the five-minute default, because readers think between answers.
- **Sample paper.** The end-to-end test builds a synthetic five-page paper locally instead of downloading one, so it runs offline. `--pdf` takes a real paper.
- **Giving up** ends on a "Not there yet." report rather than the success screen.
- **`PROBER_MAX_REQUIRED_LEVEL`** exists so the end screen can be reached in a demo.

## Layout

```
src/app/api/ingest, src/app/api/turn   the two routes
src/lib/engine/                        rules, report, what the browser may see (pure, unit-tested)
src/lib/server/                        Anthropic client, prompts, schemas, sessions, ingest, turn
src/lib/client/                        fetch helpers, pdf.js loading, caption and passage search
src/components/                        upload screen, PDF pane, chat pane, map pane, report
scripts/                               sample paper, mock API, end-to-end test
```
