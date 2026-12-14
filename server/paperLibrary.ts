import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { NormalizedPaper } from "./paperGenerator.ts";

const PAPER_ROOT = path.resolve(process.cwd(), "data", "question_papers");

export interface SavedPaperRecord {
  paper_id: string;
  title: string;
  subject: string;
  created_at: string;
  config: Record<string, unknown>;
  paper: NormalizedPaper;
  markdown: string;
  html: string;
}

export interface PaperSummary {
  paper_id: string;
  title: string;
  subject: string;
  created_at: string;
}

const memoryStore = new Map<string, SavedPaperRecord>();

function ensureRoot(): void {
  fs.mkdirSync(PAPER_ROOT, { recursive: true });
}

function makeTimestampId(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const ts =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `${ts}_${crypto.randomBytes(4).toString("hex")}`;
}

export function saveQuestionPaper(params: {
  subject: string;
  payload: { paper: NormalizedPaper; markdown: string; html: string };
  config: Record<string, unknown>;
  paperName?: string | null;
}): PaperSummary {
  ensureRoot();
  const paperId = makeTimestampId();
  const title = params.paperName || params.payload.paper?.title || `${params.subject} Question Paper`;
  const createdAt = new Date().toISOString();

  const record: SavedPaperRecord = {
    paper_id: paperId,
    title,
    subject: params.subject,
    created_at: createdAt,
    config: params.config,
    paper: params.payload.paper,
    markdown: params.payload.markdown,
    html: params.payload.html,
  };

  memoryStore.set(paperId, record);

  const runDir = path.join(PAPER_ROOT, paperId);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "paper.json"), JSON.stringify(record, null, 2), "utf-8");

  return {
    paper_id: paperId,
    title,
    subject: params.subject,
    created_at: createdAt,
  };
}

export function getQuestionPaper(paperId: string): SavedPaperRecord {
  const cached = memoryStore.get(paperId);
  if (cached) return cached;

  const jsonPath = path.join(PAPER_ROOT, paperId, "paper.json");
  if (!fs.existsSync(jsonPath)) {
    throw new Error(`Question paper not found: ${paperId}`);
  }
  const record = JSON.parse(fs.readFileSync(jsonPath, "utf-8")) as SavedPaperRecord;
  memoryStore.set(paperId, record);
  return record;
}

export function listQuestionPapers(): PaperSummary[] {
  ensureRoot();
  const recordsMap = new Map<string, PaperSummary>();

  for (const rec of memoryStore.values()) {
    recordsMap.set(rec.paper_id, {
      paper_id: rec.paper_id,
      title: rec.title,
      subject: rec.subject,
      created_at: rec.created_at,
    });
  }

  for (const folder of fs.readdirSync(PAPER_ROOT)) {
    const jsonPath = path.join(PAPER_ROOT, folder, "paper.json");
    if (!fs.existsSync(jsonPath)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(jsonPath, "utf-8")) as SavedPaperRecord;
      const id = data.paper_id || folder;
      recordsMap.set(id, {
        paper_id: id,
        title: data.title || "Untitled",
        subject: data.subject || "Unknown",
        created_at: data.created_at || "",
      });
    } catch {
      continue;
    }
  }

  return Array.from(recordsMap.values()).sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
}

export function deleteQuestionPaper(paperId: string): void {
  const runDir = path.join(PAPER_ROOT, paperId);
  const existed = memoryStore.delete(paperId) || fs.existsSync(runDir);
  if (!existed) {
    throw new Error(`Question paper not found: ${paperId}`);
  }
  if (fs.existsSync(runDir)) {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}
