import crypto from "crypto";
import fs from "fs";
import path from "path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { extractPdfAndEvaluate } from "./llm.ts";

const EVALUATION_ROOT = path.resolve(process.cwd(), "data", "evaluations");

export interface EvaluationItem {
  qno: string;
  status: string;
  awarded: number;
  max_marks: number;
  remark: string;
  symbol: string;
}

export interface EvaluationResultPayload {
  evaluation_id: string;
  question_paper_id: string | null;
  ocr_text: string;
  evaluation: {
    total_marks: number;
    max_marks: number;
    items: EvaluationItem[];
    summary: string;
  };
  corrected_pdf_path: string;
  created_at: string;
}

export interface EvaluationListRow {
  evaluation_id: string;
  question_paper_id: string | null;
  created_at: string;
  total_marks: number;
  max_marks: number;
  summary: string;
  corrected_pdf_url: string;
}

const memoryEvaluations = new Map<string, EvaluationResultPayload>();

function ensureEvaluationRoot(): void {
  fs.mkdirSync(EVALUATION_ROOT, { recursive: true });
}

function makeTimestampId(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const ts =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `${ts}_${crypto.randomBytes(4).toString("hex")}`;
}

function extractJson(text: string): Record<string, unknown> | null {
  const body = text.trim();
  if (body.startsWith("{") && body.endsWith("}")) {
    try {
      return JSON.parse(body) as Record<string, unknown>;
    } catch {
      // fall through
    }
  }
  const match = body.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function sanitizeForWinAnsi(input: string): string {
  return input
    .replace(/✓/g, "[OK]")
    .replace(/✗/g, "[X]")
    .replace(/~/g, "[~]")
    .replace(/[^\x20-\x7E]/g, " ");
}

async function annotatePdf(
  sourceBuffer: Buffer,
  outputPath: string,
  evaluation: EvaluationResultPayload["evaluation"],
): Promise<void> {
  const pdfDoc = await PDFDocument.load(sourceBuffer, { ignoreEncryption: true });
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pages = pdfDoc.getPages();
  if (pages.length > 0) {
    const firstPage = pages[0];
    const { width, height } = firstPage.getSize();

    // Header box near top of page 1
    const boxWidth = Math.max(width - 60, 200);
    const boxHeight = 42;
    const boxX = 30;
    const boxY = height - 62;

    firstPage.drawRectangle({
      x: boxX,
      y: boxY,
      width: boxWidth,
      height: boxHeight,
      borderColor: rgb(0.1, 0.3, 0.1),
      borderWidth: 1.2,
      color: rgb(0.96, 0.99, 0.96),
    });

    const headerText = sanitizeForWinAnsi(`Total Marks: ${evaluation.total_marks}/${evaluation.max_marks}`);
    firstPage.drawText(headerText, {
      x: boxX + 14,
      y: boxY + 14,
      size: 14,
      font: boldFont,
      color: rgb(0.1, 0.3, 0.1),
    });

    // Annotate per-question remarks neatly along the right margin across available space
    const items = evaluation.items ?? [];
    items.forEach((item, idx) => {
      const targetPage = pages[Math.min(Math.floor(idx / 24), pages.length - 1)];
      const { width: pw, height: ph } = targetPage.getSize();
      const rowIdx = idx % 24;
      const yPos = ph - 88 - rowIdx * 24;
      if (yPos < 28) return;

      const label = sanitizeForWinAnsi(
        `Q${item.qno}: ${item.symbol || "~"} ${item.awarded}/${item.max_marks} ${item.remark || ""}`.slice(0, 52),
      );
      const xPos = Math.max(pw - 245, 24);

      targetPage.drawRectangle({
        x: xPos - 4,
        y: yPos - 4,
        width: 225,
        height: 18,
        borderColor: rgb(0.1, 0.2, 0.6),
        borderWidth: 0.6,
        color: rgb(0.97, 0.98, 1),
        opacity: 0.88,
      });

      targetPage.drawText(label, {
        x: xPos,
        y: yPos + 1,
        size: 8.5,
        font,
        color: rgb(0.1, 0.2, 0.6),
      });
    });
  }

  const annotatedBytes = await pdfDoc.save();
  fs.writeFileSync(outputPath, annotatedBytes);
}

export async function evaluateAnswerSheet(params: {
  pdfBuffer: Buffer;
  questionPaperText: string;
  maxTotalMarks: number;
  questionPaperId: string | null;
}): Promise<EvaluationResultPayload> {
  ensureEvaluationRoot();
  const evaluationId = makeTimestampId();
  const runDir = path.join(EVALUATION_ROOT, evaluationId);
  fs.mkdirSync(runDir, { recursive: true });

  const sourcePdfPath = path.join(runDir, "answer_sheet.pdf");
  fs.writeFileSync(sourcePdfPath, params.pdfBuffer);

  const { ocrText, evaluationRaw } = await extractPdfAndEvaluate({
    pdfBuffer: params.pdfBuffer,
    questionPaperText: params.questionPaperText,
    maxTotalMarks: params.maxTotalMarks,
  });

  const parsed = extractJson(evaluationRaw);
  const evaluation: EvaluationResultPayload["evaluation"] = parsed
    ? {
        total_marks: Number(parsed.total_marks ?? 0),
        max_marks: Number(parsed.max_marks ?? params.maxTotalMarks),
        items: Array.isArray(parsed.items)
          ? parsed.items.map((it) => {
              const row = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
              return {
                qno: String(row.qno ?? ""),
                status: String(row.status ?? "incorrect"),
                awarded: Number(row.awarded ?? 0),
                max_marks: Number(row.max_marks ?? 1),
                remark: String(row.remark ?? ""),
                symbol: String(row.symbol ?? "~"),
              };
            })
          : [],
        summary: String(parsed.summary ?? ""),
      }
    : {
        total_marks: 0,
        max_marks: params.maxTotalMarks,
        items: [],
        summary: "Evaluation parsing failed. Please retry.",
      };

  const correctedPdfPath = path.join(runDir, "corrected_answer_sheet.pdf");
  await annotatePdf(params.pdfBuffer, correctedPdfPath, evaluation);

  const payload: EvaluationResultPayload = {
    evaluation_id: evaluationId,
    question_paper_id: params.questionPaperId,
    ocr_text: ocrText,
    evaluation,
    corrected_pdf_path: correctedPdfPath,
    created_at: new Date().toISOString(),
  };

  memoryEvaluations.set(evaluationId, payload);
  fs.writeFileSync(path.join(runDir, "result.json"), JSON.stringify(payload, null, 2), "utf-8");

  return payload;
}

export function getEvaluationResult(evaluationId: string): EvaluationResultPayload {
  const cached = memoryEvaluations.get(evaluationId);
  if (cached) return cached;

  const resultPath = path.join(EVALUATION_ROOT, evaluationId, "result.json");
  if (!fs.existsSync(resultPath)) {
    throw new Error(`Evaluation not found: ${evaluationId}`);
  }
  const payload = JSON.parse(fs.readFileSync(resultPath, "utf-8")) as EvaluationResultPayload;
  memoryEvaluations.set(evaluationId, payload);
  return payload;
}

export function listEvaluations(): EvaluationListRow[] {
  ensureEvaluationRoot();
  const rowsMap = new Map<string, EvaluationListRow>();

  for (const item of memoryEvaluations.values()) {
    rowsMap.set(item.evaluation_id, {
      evaluation_id: item.evaluation_id,
      question_paper_id: item.question_paper_id,
      created_at: item.created_at,
      total_marks: item.evaluation.total_marks,
      max_marks: item.evaluation.max_marks,
      summary: item.evaluation.summary,
      corrected_pdf_url: `/evaluation/${item.evaluation_id}/corrected-pdf`,
    });
  }

  for (const folder of fs.readdirSync(EVALUATION_ROOT)) {
    const resultPath = path.join(EVALUATION_ROOT, folder, "result.json");
    if (!fs.existsSync(resultPath)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(resultPath, "utf-8")) as EvaluationResultPayload;
      const id = data.evaluation_id || folder;
      const ev = data.evaluation ?? { total_marks: 0, max_marks: 0, summary: "" };
      rowsMap.set(id, {
        evaluation_id: id,
        question_paper_id: data.question_paper_id ?? null,
        created_at: data.created_at || "",
        total_marks: ev.total_marks ?? 0,
        max_marks: ev.max_marks ?? 0,
        summary: ev.summary ?? "",
        corrected_pdf_url: `/evaluation/${id}/corrected-pdf`,
      });
    } catch {
      continue;
    }
  }

  return Array.from(rowsMap.values()).sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
}

export function deleteEvaluation(evaluationId: string): void {
  const runDir = path.join(EVALUATION_ROOT, evaluationId);
  const existed = memoryEvaluations.delete(evaluationId) || fs.existsSync(runDir);
  if (!existed) {
    throw new Error(`Evaluation not found: ${evaluationId}`);
  }
  if (fs.existsSync(runDir)) {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}
