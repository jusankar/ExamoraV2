import fs from "fs";
import path from "path";

export interface VectorMetadata {
  source_type?: string;
  subject?: string;
  year?: number | null;
  file_path?: string;
  relative_path?: string;
  file_name?: string;
  page_no?: number;
  chunk_id?: number;
  [key: string]: unknown;
}

export interface RetrievedItem {
  text: string;
  metadata: VectorMetadata;
  distance: number;
  index: number;
  score: number;
}

export interface RetrievalFilters {
  subject?: string | null;
  source_types?: string[];
  year_from?: number;
  year_to?: number;
}

const SOURCE_WEIGHTS: Record<string, number> = {
  TextBooks: 1.35,
  PYQ: 1.2,
  SQP: 1.05,
  MarkingScheme: 1.1,
  Curriculum: 1.05,
};

const STORE_DIR = path.resolve(process.cwd(), "data", ".vector_store");
const DOCUMENTS_PATH = path.join(STORE_DIR, "documents.json");
const METADATA_PATH = path.join(STORE_DIR, "metadata.json");

let documents: string[] = [];
let metadatas: VectorMetadata[] = [];
let loaded = false;

function loadStore(): void {
  if (loaded) return;
  loaded = true;
  try {
    if (fs.existsSync(DOCUMENTS_PATH)) {
      documents = JSON.parse(fs.readFileSync(DOCUMENTS_PATH, "utf-8"));
    }
    if (fs.existsSync(METADATA_PATH)) {
      metadatas = JSON.parse(fs.readFileSync(METADATA_PATH, "utf-8"));
    }
    if (documents.length !== metadatas.length) {
      const limit = Math.min(documents.length, metadatas.length);
      documents = documents.slice(0, limit);
      metadatas = metadatas.slice(0, limit);
    }
  } catch (err) {
    console.warn("Failed to load vector store JSON files:", err);
    documents = [];
    metadatas = [];
  }
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2);
}

function subjectMatches(metaSubject: unknown, filterSubject: string): boolean {
  const normalize = (val: string) => val.toLowerCase().replace(/[^a-z0-9]/g, "");
  const actual = normalize(String(metaSubject ?? ""));
  const target = normalize(filterSubject);
  if (!actual || !target) return false;
  if (actual === target || actual.startsWith(target)) return true;
  if (target === "mathematics" && (actual.includes("math") || actual.startsWith("ms"))) {
    return true;
  }
  if (target === "englishlanguagelliterature" || target === "englishlanguageliterature") {
    return actual.includes("englishll") || actual === "english";
  }
  if (target.startsWith("english") && actual === "english") {
    return true;
  }
  return false;
}

function passesFilters(metadata: VectorMetadata, filters: RetrievalFilters): boolean {
  if (filters.subject && !subjectMatches(metadata.subject, filters.subject)) {
    return false;
  }

  if (filters.source_types && filters.source_types.length > 0) {
    const allowed = new Set(filters.source_types.map((s) => s.toLowerCase()));
    if (!allowed.has(String(metadata.source_type ?? "").toLowerCase())) {
      return false;
    }
  }

  const year = metadata.year;
  if (year !== null && year !== undefined) {
    if (filters.year_from !== undefined && year < filters.year_from) return false;
    if (filters.year_to !== undefined && year > filters.year_to) return false;
  }

  return true;
}

export function retrieveContext(
  query: string,
  topK = 6,
  filters: RetrievalFilters = {},
): RetrievedItem[] {
  loadStore();
  if (documents.length === 0) return [];

  const queryTokens = Array.from(new Set(tokenize(query)));
  const scored: RetrievedItem[] = [];

  for (let i = 0; i < documents.length; i++) {
    const meta = metadatas[i] ?? {};
    if (!passesFilters(meta, filters)) continue;

    const docText = documents[i] ?? "";
    const lowerDoc = docText.toLowerCase();

    let hits = 0;
    for (const token of queryTokens) {
      if (lowerDoc.includes(token)) {
        hits += 1;
      }
    }

    const relevance = queryTokens.length > 0 ? hits / queryTokens.length : 0.1;
    const distance = 1.0 - relevance;
    const sourceType = String(meta.source_type ?? "Unknown");
    const weight = SOURCE_WEIGHTS[sourceType] ?? 1.0;
    const score = (weight * (0.2 + relevance)) / (1.0 + distance);

    scored.push({
      text: docText,
      metadata: meta,
      distance,
      index: i,
      score,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

export function getStoreStats(): {
  total_chunks: number;
  by_source_type: Record<string, number>;
  by_subject: Record<string, number>;
  by_year: Record<string, number>;
} {
  loadStore();
  const bySourceType: Record<string, number> = {};
  const bySubject: Record<string, number> = {};
  const byYear: Record<string, number> = {};

  for (const meta of metadatas) {
    const sourceType = String(meta.source_type ?? "Unknown");
    const subject = String(meta.subject ?? "General");
    const year = meta.year;

    bySourceType[sourceType] = (bySourceType[sourceType] ?? 0) + 1;
    bySubject[subject] = (bySubject[subject] ?? 0) + 1;
    if (year !== null && year !== undefined) {
      const yearKey = String(year);
      byYear[yearKey] = (byYear[yearKey] ?? 0) + 1;
    }
  }

  const sortDict = (d: Record<string, number>) =>
    Object.fromEntries(Object.entries(d).sort((a, b) => b[1] - a[1]));

  return {
    total_chunks: documents.length,
    by_source_type: sortDict(bySourceType),
    by_subject: sortDict(bySubject),
    by_year: sortDict(byYear),
  };
}
