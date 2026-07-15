# ADAS Tutor — RAG-based Driving Assistant Tutor

A chat-based tutoring assistant for Advanced Driver Assistance Systems (ADAS), built with Node.js/Express, a vanilla-JS frontend, and Gemini via LangChain. Answers are grounded in a local ADAS knowledge base using Retrieval-Augmented Generation (RAG), and the app tracks each user's per-topic knowledge to tailor its explanations.

## What it does

The tutor covers six ADAS topics: Active Cruise Control, Manual Speed Limiter, Speed Limit Assistant, Steering Assistant, Extended Traffic Jam Assistant, and Automatic Lane Change. On each question it:

1. **Retrieves** the most relevant document chunks from an HNSWLib vector store. Referential follow-ups ("and how do I turn it off?") are first rewritten into self-contained retrieval queries using recent conversation history.
2. **Streams** a Gemini-generated answer (SSE) grounded in the retrieved context, adapted to the user's chat mode and per-topic knowledge level. Answers state explicitly when the documentation doesn't cover something rather than guessing — this is safety-relevant subject matter.
3. **Updates** the user's knowledge profile with a second LLM call after each exchange, so explanations progressively skip what the user already knows.

The frontend supports text-to-speech (Google Cloud TTS with browser fallback) and microphone input (recordings transcribed server-side via Gemini).

### Chat modes

- **`pre-drive`** — thorough: covers the concept, practice, and any conditions/limitations.
- **`in-drive`** — action-first: short numbered steps, defers detail to "pull over for the full answer".

### Context modes (`CONTEXT_MODE`)

- **`rag`** (default) — similarity-search retrieval; only the most relevant chunks are sent. Requires the vector store.
- **`full-fixed`** — all docs in the prompt in stable alphabetical order; deterministic baseline, no retrieval.
- **`full-ordered`** — all docs in the prompt, most question-relevant docs first (exploits LLM primacy bias).

### Knowledge modes (`KNOWLEDGE_MODE`)

- **`descriptions`** (default) — free-text per-topic notes, rewritten by the LLM after each exchange.
- **`scores`** — three tiers per topic (Beginner / Intermediate / Expert), ratcheted up only.

## Setup

1. **Install dependencies**
   ```bash
   npm install
   ```
2. **Configure environment**
   Copy `.env.example` to `.env` and set `GOOGLE_API_KEY` (used for the Gemini LLM, embeddings, and Google TTS). See `.env.example` for all tunables (retrieval K/threshold, model fallback chain, chunk size, etc.).
3. **Build the vector store**
   ```bash
   npm run rag:embed
   ```
   Processes the documents in `rag/docs/` and writes an HNSWLib index to `rag/storage/` — required before the server can start in RAG mode.
4. **Start the app**
   ```bash
   npm start
   ```
   Open http://localhost:3000.

## Reliability

- **Model fallback chain** — every chat call tries a list of Gemini models in order (most capable first) and falls through on rate-limit/overload errors, optionally retrying on a second API key first.
- **Grounding** — the exact rendered system prompt is logged for every turn, and prompt wording is shared between the live server and the test suites (`core/prompt-templates.js`) so the two can't drift.
- **Token & cost tracking** — every LLM call logs exact token counts from the API's usage metadata plus an estimated USD cost (`core/pricing.js`).

## Tests

- **`npm run rag:test-scenarios`** — retrieval-only scenarios (no LLM calls): runs a fixed question set against the vector store and checks the expected source documents are retrieved within the similarity threshold.
- **`npm run rag:test-rewrite`** — scores the query rewriter in isolation: trigger accuracy plus raw-vs-rewritten retrieval hit/top-1 rates over referential, self-contained, and negative scenario classes.

## Project structure

```
api-server.js          — Express server (entry point)
app-config.js          — KNOWLEDGE_MODE / CONTEXT_MODE constants
core/                  — LLM fallback chain, prompt templates, query rewrite,
                         full-context loader, pricing, logging
rag/docs/              — ADAS source documents
rag/embed-docs.js      — embedding pipeline (Gemini embeddings → HNSWLib)
rag/tests/             — retrieval test scenarios + runner
tests/                 — query-rewrite test suite
users/                 — per-user knowledge profiles (JSON, gitignored)
public/                — vanilla JS frontend
```
