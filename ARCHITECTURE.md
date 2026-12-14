# Examora — System Architecture

Examora is a full-stack **CBSE Class X Question Paper Generator and Answer Sheet Evaluator**. It combines a React/Tailwind teacher console with a Node.js + Express backend, a local Retrieval-Augmented Generation (RAG) corpus built from CBSE Class X materials, server-side Gemini AI generation/multimodal evaluation, and automated PDF annotation.

---

## 1. High-Level Architecture

Examora runs as a **single unified Node.js process** on port `3000` (`0.0.0.0`):

```text
+-------------------------------------------------------------------+
|                   Browser (Teacher Console UI)                    |
|   React 18 + TypeScript + Tailwind CSS + Radix UI (frontend-shadcn)
+---------------------------------+---------------------------------+
                                  | HTTP / REST / Multipart PDF
                                  v
+-------------------------------------------------------------------+
|               Express Server (server.ts, Port 3000)               |
|  - Dev: Mounts Vite middleware (SPA at / and /teacher)            |
|  - Prod: Serves static bundle from frontend-shadcn/dist           |
+----+-----------------------+------------------------+-------------+
     |                       |                        |
     v                       v                        v
+-----------+       +------------------+     +----------------------+
| Paper RAG |       | Answer Evaluator |     | Persistence Layer    |
| Pipeline  |       | (pdf-lib +       |     | - data/question_papers
|           |       |  Gemini PDF)     |     | - data/evaluations   |
+-----+-----+       +--------+---------+     +----------------------+
      |                      |
      v                      v
+----------------+   +----------------------------------------------+
| Local Corpus   |   | Gemini AI Gateway (server/llm.ts)            |
| data/          |   | - @google/genai SDK (server-side only)       |
| .vector_store/ |   | - Primary: gemini-4-hydrogen                 |
| (4,699 chunks) |   | - Fallback on 503: gemini-3.5-flash-lite     |
+----------------+   +----------------------------------------------+
```

---

## 2. Project Structure

```text
.
├── server.ts                      # Express entry point, API routes, Vite middleware / static serving
├── server/
│   ├── vectorStore.ts             # Loads data/.vector_store JSON & performs weighted RAG retrieval
│   ├── llm.ts                     # Server-side Gemini (@google/genai) client, retry & PDF evaluation
│   ├── paperGenerator.ts          # Subject/chapter catalog, RAG prompt assembly, JSON->Markdown->HTML
│   ├── paperLibrary.ts            # CRUD & disk/memory persistence for generated question papers
│   └── answerEvaluator.ts         # Multimodal answer evaluation & pdf-lib PDF annotation engine
├── frontend-shadcn/               # React + Vite + Tailwind + Radix teacher UI
│   ├── index.html                 # HTML entry point
│   ├── vite.config.ts             # Vite build & alias configuration (@ -> ./src)
│   ├── tailwind.config.ts         # Design tokens & content paths
│   └── src/
│       ├── App.tsx                # Main Teacher UI (Question Preparation & Answer Correction tabs)
│       ├── index.css              # Global Tailwind & light/dark theme CSS variables
│       └── components/ui/         # Reusable UI primitives (Card, Button, Badge, Label, Textarea)
├── data/
│   ├── CBSE X/                    # Source CBSE PDFs (TextBooks, PYQ, SQP, MarkingScheme, ReadingMaterials)
│   ├── .vector_store/             # Pre-indexed corpus: documents.json, metadata.json, index.faiss
│   ├── question_papers/           # Saved generated papers (<paper_id>/paper.json)
│   └── evaluations/               # Uploaded PDFs, OCR/eval JSON, corrected PDFs (<evaluation_id>/)
├── package.json                   # Unified Node.js dependencies & scripts (dev, build, start, lint)
├── tsconfig.json                  # TypeScript config for server.ts & server/*
├── metadata.json                  # App metadata & server-side Gemini capability declaration
└── .env.example                   # Environment variable template (GEMINI_API_KEY)
```

---

## 3. Tools and Technologies Used

| Layer | Technology / Library | Purpose |
| :--- | :--- | :--- |
| **Runtime** | Node.js 22 + `tsx` | Executes TypeScript server (`server.ts`) directly in dev and prod |
| **Web Server** | Express (`express`) | Serves REST endpoints, file downloads, and SPA HTML/assets |
| **File Uploads** | `multer` (MemoryStorage) | Handles multipart PDF uploads up to 25 MB |
| **Frontend Framework** | React 18 + TypeScript | Reactive teacher UI with two-tab workspace |
| **Build & Dev Tooling** | Vite 6 | Middleware dev server and production bundler (`frontend-shadcn/dist`) |
| **Styling & UI** | Tailwind CSS, Radix UI, `lucide-react`, `class-variance-authority`, `clsx`, `tailwind-merge` | Responsive light/dark UI components and icons |
| **AI & Multimodal OCR** | `@google/genai` (`gemini-4-hydrogen`, `gemini-3.5-flash-lite`) | Generates structured board papers and reads/evaluates PDF answer sheets |
| **PDF Manipulation** | `pdf-lib` | Draws total-score banner and per-question grading annotations onto PDFs |
| **Config Management** | `dotenv` | Loads `GEMINI_API_KEY` from `.env` or environment secrets |

---

## 4. How the System Works (Step-by-Step)

### A. Server Boot & UI Delivery
1. `npm run dev` executes `tsx server.ts`.
2. `server.ts` initializes Express with JSON body parsing (`10mb` limit) and `multer` memory upload handling.
3. All REST API routes (`/subjects`, `/chapters/:subject`, `/generate-paper`, `/papers`, `/evaluation/*`, etc.) are registered first.
4. In development (`NODE_ENV !== "production"`), Vite is mounted in `middlewareMode` with HMR/WebSockets disabled (`ws: false`, `hmr: false`) so it shares port `3000` cleanly; in production, `frontend-shadcn/dist` is served statically.
5. Both `/` and `/teacher` serve the React Teacher UI.
6. On mount, `App.tsx` fetches `/subjects`, `/papers`, and `/evaluation` to populate dropdowns and saved history tables.

### B. Question Paper Generation (RAG Pipeline)
1. **Teacher Configuration**: In the **Question Preparation** tab, the teacher picks a subject (e.g., `Science`, `Mathematics`), chooses *Full Portion* or specific *Chapters*, selects allowed mark values (`1`, `2`, `3`, `5`), difficulty (`easy`, `moderate`, `hard`), question type bias (`board-mix`, `competency`, `case-based`, `pyq-pattern`), optional instructions, and an optional paper name.
2. **API Request**: Clicking **Generate & Save Paper** sends `POST /generate-paper` to `server.ts`.
3. **Corpus Retrieval (`server/vectorStore.ts`)**:
   - Lazily loads `data/.vector_store/documents.json` and `metadata.json` (4,699 indexed CBSE Class X chunks).
   - `generatePaper` runs targeted filtered queries across five source categories using weighted BM25-style token matching and subject normalization:
     - `TextBooks` (weight `1.35`, top 8)
     - `PYQ` — Previous Year Questions (weight `1.20`, top 5)
     - `MarkingScheme` (weight `1.10`, top 5)
     - `SQP` — Sample Question Papers (weight `1.05`, top 5)
     - `Curriculum` (weight `1.05`, top 3)
     - Plus a general subject fallback (top 4)
   - Deduplicates by chunk index and takes the top 20 context chunks.
4. **LLM Generation & Validation (`server/llm.ts` & `server/paperGenerator.ts`)**:
   - Constructs a strict CBSE board-setter prompt embedding teacher constraints and retrieved chunks.
   - Calls `gemini-4-hydrogen` via `@google/genai` with `responseMimeType: "application/json"`.
   - Parses and normalizes the JSON into sections, questions, MCQ options, passages, case studies, and sub-questions.
   - Runs `paperHasMissingArtifacts()` to detect dangling references (e.g., *"which of the following"* without `options`, or *"read the given passage"* without `passage`). If detected, triggers one corrective regeneration pass.
5. **Formatting & Pagination**:
   - Converts normalized JSON -> structured Markdown (`buildMarkdown`) -> printable HTML (`buildPrintableHtml`).
   - The HTML embeds a client-side pagination script that measures rendered DOM heights and splits content into A4 pages (`Page X of N` footers), emitting `examora:paginated`.
6. **Persistence & Preview**:
   - `server/paperLibrary.ts` stores the full record (`paper`, `markdown`, `html`, `config`) in memory and writes `data/question_papers/<paper_id>/paper.json`.
   - The UI loads the returned `html` into an `iframe` (`srcDoc`), tracks total pages, enables page navigation buttons, and supports **Print / Save PDF**.

### C. Answer Sheet Evaluation & PDF Annotation
1. **Upload & Selection**: In the **Answer Correction** tab, the teacher selects a stored question paper (`question_paper_id`), uploads a student's PDF (`answer_pdf`), sets `max_total_marks` (default `80`), and clicks **Evaluate & Save Correction**.
2. **Validation & Context Lookup (`server.ts`)**:
   - Verifies the uploaded file is `application/pdf`.
   - Fetches the stored question paper Markdown/JSON from `paperLibrary.ts` to use as the grading rubric.
3. **Multimodal PDF Reading & Grading (`server/llm.ts`)**:
   - Encodes the uploaded PDF bytes as base64 (`inlineData` with `mimeType: "application/pdf"`) and sends it alongside the question paper text to `gemini-4-hydrogen` in JSON mode.
   - Gemini reads handwritten or digital student answers across all pages and returns structured JSON:
     - `ocr_text`: transcribed text per page
     - `total_marks` and `max_marks`
     - `items`: array of `{ qno, status, awarded, max_marks, remark, symbol }`
     - `summary`: concise overall feedback
4. **PDF Annotation (`server/answerEvaluator.ts`)**:
   - Loads the uploaded PDF with `pdf-lib` and embeds standard Helvetica fonts.
   - Sanitizes Unicode symbols (`✓` -> `[OK]`, `✗` -> `[X]`, `~` -> `[~]`) for WinAnsi font compatibility.
   - Draws a green summary box at the top of Page 1 (`Total Marks: X/Y`).
   - Draws per-question score/remark badges along the right margin across pages.
   - Writes the annotated output to `data/evaluations/<evaluation_id>/corrected_answer_sheet.pdf`, saves `answer_sheet.pdf` and `result.json`, and caches the record in memory.
5. **Review & Print**:
   - Returns score, summary, item breakdown, and `corrected_pdf_url` (`/evaluation/<id>/corrected-pdf`).
   - The UI embeds the annotated PDF directly in an `iframe` and allows downloading or printing it.

---

## 5. API Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/` and `/teacher` | Serves the React Teacher Console UI |
| `GET` | `/subjects` | Lists supported CBSE Class X subjects |
| `GET` | `/chapters/:subject` | Lists chapters for the selected subject |
| `GET` | `/stats` | Returns chunk counts by source type, subject, and year |
| `POST` | `/ingest` | Returns current pre-indexed vector store statistics |
| `POST` | `/generate-question` | Generates a single CBSE Markdown question with marking guidance |
| `POST` | `/generate-paper` | Runs full RAG pipeline, returns JSON/Markdown/HTML, and optionally saves paper |
| `GET` | `/papers` | Lists all stored question papers |
| `GET` | `/papers/:paper_id` | Retrieves a specific saved paper (including HTML & Markdown) |
| `DELETE` | `/papers/:paper_id` | Deletes a saved question paper |
| `POST` | `/evaluation/evaluate-answer-sheet` | Evaluates an uploaded answer-sheet PDF against a paper and annotates it |
| `GET` | `/evaluation` | Lists all stored evaluation records |
| `GET` | `/evaluation/:evaluation_id` | Retrieves full OCR text, item-level scores, and metadata for an evaluation |
| `GET` | `/evaluation/:evaluation_id/corrected-pdf` | Streams the annotated PDF inline (`application/pdf`) |
| `DELETE` | `/evaluation/:evaluation_id` | Deletes an evaluation record and its PDF artifacts |

---

## 6. Reliability, Resilience & Security Design

- **Server-Side AI Key Isolation**: `GEMINI_API_KEY` is read strictly on the server via `process.env.GEMINI_API_KEY` in `server/llm.ts` and is never exposed to the browser bundle.
- **Retry & Model Fallback**: `callWithRetry` in `server/llm.ts` handles transient `503 UNAVAILABLE`, `429`, and network errors with exponential backoff (`1s`, `2s`) on `gemini-4-hydrogen` before falling back to `gemini-3.5-flash-lite`.
- **Dual Storage (Disk + Memory)**: Both `paperLibrary.ts` and `answerEvaluator.ts` maintain an in-memory `Map` alongside JSON/PDF persistence under `data/`, ensuring fast reads and resilience.
- **Graceful Shutdown**: `server.ts` handles `SIGTERM` and `SIGINT` to close the HTTP listener cleanly and avoid port conflicts on restart.
