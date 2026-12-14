import "dotenv/config";
import express from "express";
import fs from "fs";
import multer from "multer";
import path from "path";
import { createServer as createViteServer } from "vite";

import {
  deleteEvaluation,
  evaluateAnswerSheet,
  getEvaluationResult,
  listEvaluations,
} from "./server/answerEvaluator.ts";
import {
  generatePaper,
  generateSingleQuestion,
  getChaptersForSubject,
  getSupportedSubjects,
} from "./server/paperGenerator.ts";
import {
  deleteQuestionPaper,
  getQuestionPaper,
  listQuestionPapers,
  saveQuestionPaper,
} from "./server/paperLibrary.ts";
import { getStoreStats } from "./server/vectorStore.ts";

const PORT = 3000;
const HOST = "0.0.0.0";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "10mb" }));

  // --- Question & Paper Routes ---
  app.post("/generate-question", async (req, res) => {
    try {
      const { query, subject, section, marks, difficulty, question_type } = req.body ?? {};
      if (!query || String(query).trim().length < 3) {
        res.status(400).json({ detail: "query must be at least 3 characters." });
        return;
      }
      const result = await generateSingleQuestion({
        query: String(query),
        subject: subject ?? null,
        section: section ?? null,
        marks: marks !== undefined && marks !== null ? Number(marks) : null,
        difficulty: difficulty ?? null,
        question_type: question_type ?? null,
      });
      res.json({ question: result });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to generate question.";
      res.status(500).json({ detail: message });
    }
  });

  app.get("/stats", (_req, res) => {
    res.json({ status: "ok", summary: getStoreStats() });
  });

  app.post("/ingest", (_req, res) => {
    res.json({
      status: "ok",
      summary: {
        ...getStoreStats(),
        note: "Using pre-indexed CBSE Class X vector store in data/.vector_store.",
      },
    });
  });

  app.get("/subjects", (_req, res) => {
    res.json({ status: "ok", subjects: getSupportedSubjects() });
  });

  app.get("/chapters/:subject", (req, res) => {
    const subject = req.params.subject;
    res.json({
      status: "ok",
      subject,
      chapters: getChaptersForSubject(subject),
    });
  });

  app.post("/generate-paper", async (req, res) => {
    try {
      const body = req.body ?? {};
      if (!body.subject) {
        res.status(400).json({ detail: "subject is required." });
        return;
      }
      const result = await generatePaper(body);
      let saved = null;
      if (body.save_paper !== false) {
        saved = saveQuestionPaper({
          subject: String(body.subject),
          payload: result,
          config: body,
          paperName: body.paper_name ?? null,
        });
      }
      res.json({ status: "ok", ...result, saved_paper: saved });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to generate question paper.";
      res.status(500).json({ detail: message });
    }
  });

  app.get("/papers", (_req, res) => {
    res.json({ status: "ok", papers: listQuestionPapers() });
  });

  app.get("/papers/:paper_id", (req, res) => {
    try {
      const paper = getQuestionPaper(req.params.paper_id);
      res.json({ status: "ok", paper });
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : "Paper not found." });
    }
  });

  app.delete("/papers/:paper_id", (req, res) => {
    try {
      deleteQuestionPaper(req.params.paper_id);
      res.json({ status: "ok", deleted: req.params.paper_id });
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : "Paper not found." });
    }
  });

  // --- Evaluation Routes ---
  app.post("/evaluation/evaluate-answer-sheet", upload.single("answer_pdf"), async (req, res) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ detail: "answer_pdf file is required." });
        return;
      }
      if (file.mimetype !== "application/pdf") {
        res.status(400).json({ detail: "Only PDF is supported." });
        return;
      }

      const questionPaperId = req.body?.question_paper_id ? String(req.body.question_paper_id) : null;
      const questionPaperTextRaw = req.body?.question_paper_text ? String(req.body.question_paper_text) : "";
      const maxTotalMarks = Number(req.body?.max_total_marks || 80);

      let resolvedQuestionText = questionPaperTextRaw.trim();
      if (questionPaperId) {
        try {
          const paper = getQuestionPaper(questionPaperId);
          resolvedQuestionText = paper.markdown || JSON.stringify(paper.paper ?? {});
        } catch (err) {
          res.status(404).json({ detail: err instanceof Error ? err.message : "Question paper not found." });
          return;
        }
      }

      if (!resolvedQuestionText) {
        res.status(400).json({ detail: "question_paper_id or question_paper_text is required." });
        return;
      }

      const result = await evaluateAnswerSheet({
        pdfBuffer: file.buffer,
        questionPaperText: resolvedQuestionText,
        maxTotalMarks,
        questionPaperId,
      });

      res.json({
        status: "ok",
        evaluation_id: result.evaluation_id,
        total_marks: result.evaluation.total_marks ?? 0,
        max_marks: result.evaluation.max_marks ?? maxTotalMarks,
        summary: result.evaluation.summary ?? "",
        items: result.evaluation.items ?? [],
        corrected_pdf_url: `/evaluation/${result.evaluation_id}/corrected-pdf`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Evaluation failed.";
      res.status(500).json({ detail: message });
    }
  });

  app.get("/evaluation", (_req, res) => {
    res.json({ status: "ok", evaluations: listEvaluations() });
  });

  app.get("/evaluation/:evaluation_id", (req, res) => {
    try {
      const payload = getEvaluationResult(req.params.evaluation_id);
      res.json({ status: "ok", ...payload });
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : "Evaluation not found." });
    }
  });

  app.get("/evaluation/:evaluation_id/corrected-pdf", (req, res) => {
    try {
      const payload = getEvaluationResult(req.params.evaluation_id);
      const pdfPath = payload.corrected_pdf_path;
      if (!pdfPath || !fs.existsSync(pdfPath)) {
        res.status(404).json({ detail: "Corrected PDF not found." });
        return;
      }
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="${req.params.evaluation_id}_corrected.pdf"`,
      );
      fs.createReadStream(pdfPath).pipe(res);
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : "Evaluation not found." });
    }
  });

  app.delete("/evaluation/:evaluation_id", (req, res) => {
    try {
      deleteEvaluation(req.params.evaluation_id);
      res.json({ status: "ok", deleted: req.params.evaluation_id });
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : "Evaluation not found." });
    }
  });

  // --- Frontend Serving ---
  const frontendRoot = path.resolve(process.cwd(), "frontend-shadcn");
  const distDir = path.join(frontendRoot, "dist");

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      root: frontendRoot,
      configFile: path.join(frontendRoot, "vite.config.ts"),
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);

    app.get(["/", "/teacher"], async (req, res, next) => {
      try {
        const template = fs.readFileSync(path.join(frontendRoot, "index.html"), "utf-8");
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ "Content-Type": "text/html" }).end(html);
      } catch (e) {
        next(e);
      }
    });
  } else {
    app.use(express.static(distDir));
    app.get(["/", "/teacher"], (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`Examora server listening on http://${HOST}:${PORT}`);
  });

  const shutdown = () => {
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 500).unref();
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

startServer().catch((err) => {
  console.error("Failed to start Examora server:", err);
  process.exit(1);
});
