import { generateText } from "./llm.ts";
import { retrieveContext, type RetrievedItem } from "./vectorStore.ts";

export const SUBJECT_CHAPTERS: Record<string, string[]> = {
  Science: [
    "Chemical Reactions and Equations",
    "Acids, Bases and Salts",
    "Metals and Non-Metals",
    "Carbon and Its Compounds",
    "Life Processes",
    "Control and Coordination",
    "How Do Organisms Reproduce?",
    "Heredity and Evolution",
    "Light - Reflection and Refraction",
    "Human Eye and Colourful World",
    "Electricity",
    "Magnetic Effects of Electric Current",
    "Our Environment",
  ],
  Mathematics: [
    "Real Numbers",
    "Polynomials",
    "Pair of Linear Equations in Two Variables",
    "Quadratic Equations",
    "Arithmetic Progressions",
    "Triangles",
    "Coordinate Geometry",
    "Trigonometry",
    "Applications of Trigonometry",
    "Circles",
    "Areas Related to Circles",
    "Surface Areas and Volumes",
    "Statistics",
    "Probability",
  ],
  SocialScience: [
    "The Rise of Nationalism in Europe",
    "Nationalism in India",
    "The Making of a Global World",
    "Print Culture and the Modern World",
    "Resources and Development",
    "Forest and Wildlife Resources",
    "Water Resources",
    "Agriculture",
    "Minerals and Energy Resources",
    "Manufacturing Industries",
    "Lifelines of National Economy",
    "Power Sharing",
    "Federalism",
    "Gender, Religion and Caste",
    "Political Parties",
    "Outcomes of Democracy",
  ],
  EnglishLanguageLiterature: [
    "First Flight Prose",
    "First Flight Poems",
    "Footprints Without Feet",
    "Reading Comprehension",
    "Writing Skills",
    "Grammar",
  ],
  EnglishCommunicative: [
    "Reading Skills",
    "Writing Skills",
    "Grammar",
    "Literature",
  ],
  Tamil: ["Prose", "Poetry", "Grammar", "Composition"],
  InformationTechnology: [
    "Digital Documentation",
    "Electronic Spreadsheet",
    "Database Management",
    "Web Applications and Security",
  ],
};

export function getSupportedSubjects(): string[] {
  return Object.keys(SUBJECT_CHAPTERS).sort();
}

export function getChaptersForSubject(subject: string): string[] {
  return SUBJECT_CHAPTERS[subject] ?? [];
}

function mergeUniqueContext(...groups: RetrievedItem[][]): RetrievedItem[] {
  const seen = new Set<number>();
  const merged: RetrievedItem[] = [];
  for (const group of groups) {
    for (const item of group) {
      if (seen.has(item.index)) continue;
      seen.add(item.index);
      merged.push(item);
    }
  }
  return merged;
}

function formatContext(items: RetrievedItem[]): string {
  return items
    .map((item, idx) => {
      const m = item.metadata ?? {};
      return (
        `[${idx + 1}] ${m.source_type ?? "Unknown"} | ` +
        `${m.subject ?? "General"} | ` +
        `${m.year ?? "NA"} | ` +
        `page ${m.page_no ?? "NA"} | ` +
        `${m.file_name ?? "unknown"}\n${item.text}`
      );
    })
    .join("\n\n");
}

function extractJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      return JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      // fall through
    }
  }
  const match = trimmed.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]) as Record<string, unknown>;
  } catch {
    return null;
  }
}

interface NormalizedQuestion {
  qno: string | number;
  marks: string | number;
  text: string;
  options: string[];
  passage?: string | null;
  case_study?: string | null;
  sub_questions: unknown[];
}

interface NormalizedSection {
  name: string;
  questions: NormalizedQuestion[];
}

export interface NormalizedPaper {
  title: string;
  subject: string;
  time_allowed: string;
  max_marks: string | number;
  instructions: string[];
  sections: NormalizedSection[];
  source_notes: string[];
}

function buildMarkdown(paper: NormalizedPaper): string {
  const lines: string[] = [
    `# ${paper.title || "CBSE Class X Question Paper"}`,
    "",
    `**Subject:** ${paper.subject || "Not specified"}`,
    `**Time Allowed:** ${paper.time_allowed || "3 Hours"}`,
    `**Maximum Marks:** ${paper.max_marks || "80"}`,
    "",
    "## General Instructions",
  ];

  for (const item of paper.instructions ?? []) {
    lines.push(`- ${item}`);
  }

  for (const section of paper.sections ?? []) {
    lines.push("");
    lines.push(`## ${section.name || "Section"}`);
    for (const q of section.questions ?? []) {
      const markLabel = q.marks === 1 ? "mark" : "marks";
      lines.push(`${q.qno}. ${q.text} *(${q.marks} ${markLabel})*`);

      if (q.passage) {
        lines.push(`   **Passage:** ${q.passage}`);
      }
      if (q.case_study) {
        lines.push(`   **Case Study:** ${q.case_study}`);
      }
      if (Array.isArray(q.options) && q.options.length > 0) {
        lines.push("   **Options:**");
        q.options.forEach((opt, idx) => {
          const label = String.fromCharCode(65 + idx);
          lines.push(`   - (${label}) ${opt}`);
        });
      }
      for (const sub of q.sub_questions ?? []) {
        if (sub && typeof sub === "object") {
          const s = sub as Record<string, unknown>;
          const subQno = s.sub_qno ?? "";
          const subText = s.text ?? "";
          const subMarks = s.marks;
          if (subMarks !== undefined && subMarks !== null) {
            const subLabel = subMarks === 1 ? "mark" : "marks";
            lines.push(`   - (${subQno}) ${subText} *(${subMarks} ${subLabel})*`);
          } else {
            lines.push(`   - (${subQno}) ${subText}`);
          }
        } else {
          lines.push(`   - ${String(sub)}`);
        }
      }
    }
  }

  if (paper.source_notes && paper.source_notes.length > 0) {
    lines.push("");
    lines.push("## Source Notes");
    for (const note of paper.source_notes) {
      lines.push(`- ${note}`);
    }
  }

  return lines.join("\n");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function markdownToHtml(markdown: string): string {
  const htmlLines: string[] = [];
  let inList = false;

  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      if (inList) {
        htmlLines.push("</ul>");
        inList = false;
      }
      htmlLines.push("<p></p>");
      continue;
    }

    if (line.startsWith("# ")) {
      if (inList) {
        htmlLines.push("</ul>");
        inList = false;
      }
      htmlLines.push(`<h1>${escapeHtml(line.slice(2))}</h1>`);
    } else if (line.startsWith("## ")) {
      if (inList) {
        htmlLines.push("</ul>");
        inList = false;
      }
      htmlLines.push(`<h2>${escapeHtml(line.slice(3))}</h2>`);
    } else if (line.startsWith("- ")) {
      if (!inList) {
        htmlLines.push("<ul>");
        inList = true;
      }
      let liText = escapeHtml(line.slice(2));
      liText = liText.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
      liText = liText.replace(/\*(.*?)\*/g, "<em>$1</em>");
      htmlLines.push(`<li>${liText}</li>`);
    } else {
      if (inList) {
        htmlLines.push("</ul>");
        inList = false;
      }
      let paragraph = escapeHtml(line);
      paragraph = paragraph.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
      paragraph = paragraph.replace(/\*(.*?)\*/g, "<em>$1</em>");
      htmlLines.push(`<p>${paragraph}</p>`);
    }
  }

  if (inList) {
    htmlLines.push("</ul>");
  }

  return htmlLines.join("\n");
}

function buildPrintableHtml(markdown: string): string {
  const body = markdownToHtml(markdown);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>CBSE Question Paper</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 12mm 10mm 14mm 10mm;
    }
    :root {
      --ink: #111827;
      --rule: #c7ced9;
      --bg: #f4f7fb;
      --card: #ffffff;
    }
    body {
      margin: 0;
      color: var(--ink);
      background: radial-gradient(circle at top right, #dbeafe 0%, var(--bg) 45%, #eef2ff 100%);
      font-family: "Times New Roman", Georgia, serif;
    }
    .print-area {
      width: min(230mm, calc(100% - 24px));
      margin: 12px auto;
    }
    .page {
      width: 100%;
      height: 310mm;
      margin: 0 auto 14px;
      background: var(--card);
      box-shadow: 0 12px 32px rgba(0,0,0,.08);
      padding: 12mm 12mm 14mm;
      box-sizing: border-box;
      display: grid;
      grid-template-rows: 1fr auto;
      page-break-after: always;
    }
    .page:last-child {
      page-break-after: auto;
    }
    .page-body {
      overflow: hidden;
      height: 100%;
    }
    .page-footer {
      border-top: 1px solid var(--rule);
      font-size: 13px;
      color: #475569;
      padding-top: 6px;
      text-align: right;
    }
    #content-source {
      visibility: hidden;
      position: absolute;
      left: -10000px;
      top: -10000px;
      width: min(206mm, calc(100vw - 48px));
    }
    h1 {
      font-size: 24px;
      text-align: center;
      letter-spacing: .4px;
      text-transform: uppercase;
      margin: 0 0 12px;
      border-bottom: 2px solid var(--rule);
      padding-bottom: 10px;
    }
    h2 {
      font-size: 19px;
      margin: 20px 0 10px;
      text-transform: uppercase;
      border-bottom: 1px solid var(--rule);
      padding-bottom: 5px;
    }
    p, li {
      font-size: 16px;
      line-height: 1.55;
      margin: 0 0 9px;
    }
    ul {
      margin: 0 0 12px 22px;
      padding: 0;
    }
    @media print {
      body {
        background: #fff;
      }
      .print-area {
        width: 210mm;
        margin: 0;
      }
      .page {
        width: 210mm;
        height: 297mm;
        margin: 0;
        padding: 12mm 10mm 14mm;
        box-shadow: none;
      }
    }
  </style>
</head>
<body>
  <div id="content-source">${body}</div>
  <main class="print-area" id="print-area"></main>
  <script>
    (function paginate() {
      const source = document.getElementById("content-source");
      const output = document.getElementById("print-area");
      const nodes = Array.from(source.children);
      const pages = [];

      function newPage() {
        const page = document.createElement("section");
        page.className = "page";
        const body = document.createElement("div");
        body.className = "page-body";
        const footer = document.createElement("div");
        footer.className = "page-footer";
        page.appendChild(body);
        page.appendChild(footer);
        output.appendChild(page);
        pages.push({ page, body, footer });
        return pages[pages.length - 1];
      }

      let current = newPage();
      for (const node of nodes) {
        const clone = node.cloneNode(true);
        current.body.appendChild(clone);
        if (current.body.scrollHeight > current.body.clientHeight) {
          current.body.removeChild(clone);
          current = newPage();
          current.body.appendChild(clone);
        }
      }

      const total = pages.length;
      pages.forEach((p, i) => {
        p.footer.textContent = \`Page \${i + 1} of \${total}\`;
      });

      window.dispatchEvent(new CustomEvent("examora:paginated", { detail: { totalPages: total } }));
    })();
  </script>
</body>
</html>`;
}

function normalizePaperSchema(raw: Record<string, unknown>, fallbackSubject: string): NormalizedPaper {
  const sectionsInput = Array.isArray(raw.sections) ? raw.sections : [];
  const normalizedSections: NormalizedSection[] = sectionsInput.map((sec) => {
    const s = (sec && typeof sec === "object" ? sec : {}) as Record<string, unknown>;
    const qInput = Array.isArray(s.questions) ? s.questions : [];
    const normalizedQuestions: NormalizedQuestion[] = qInput.map((qItem) => {
      const q = (qItem && typeof qItem === "object" ? qItem : {}) as Record<string, unknown>;
      return {
        qno: (q.qno as string | number) ?? "",
        marks: (q.marks as string | number) ?? "",
        text: String(q.text ?? ""),
        options: Array.isArray(q.options) ? q.options.map(String) : [],
        passage: q.passage ? String(q.passage) : null,
        case_study: q.case_study ? String(q.case_study) : null,
        sub_questions: Array.isArray(q.sub_questions) ? q.sub_questions : [],
      };
    });
    return {
      name: String(s.name ?? "Section"),
      questions: normalizedQuestions,
    };
  });

  return {
    title: String(raw.title ?? "CBSE Board Examination - Class X"),
    subject: String(raw.subject ?? fallbackSubject ?? "Not specified"),
    time_allowed: String(raw.time_allowed ?? "3 Hours"),
    max_marks: (raw.max_marks as string | number) ?? "80",
    instructions: Array.isArray(raw.instructions) ? raw.instructions.map(String) : [],
    sections: normalizedSections,
    source_notes: Array.isArray(raw.source_notes) ? raw.source_notes.map(String) : [],
  };
}

function paperHasMissingArtifacts(paper: NormalizedPaper): boolean {
  const keywords = ["following", "passage", "case study", "based on the above"];
  for (const section of paper.sections) {
    for (const q of section.questions) {
      const text = q.text.toLowerCase();
      const hasOptions = q.options.length > 0;
      const hasPassage = Boolean(q.passage);
      const hasCase = Boolean(q.case_study);
      const hasSub = q.sub_questions.length > 0;

      if (text.includes("which of the following") && !hasOptions) return true;
      if (text.includes("read the given passage") && !hasPassage) return true;
      if (text.includes("study the case study") && !hasCase) return true;
      if (keywords.some((k) => text.includes(k)) && !(hasOptions || hasPassage || hasCase || hasSub)) {
        return true;
      }
    }
  }
  return false;
}

export async function generateSingleQuestion(params: {
  query: string;
  subject?: string | null;
  section?: string | null;
  marks?: number | null;
  difficulty?: string | null;
  question_type?: string | null;
}): Promise<string> {
  const { query, subject, section, marks, difficulty, question_type } = params;
  const baseFilters = subject ? { subject } : {};

  const textbooks = retrieveContext(query, 4, { ...baseFilters, source_types: ["TextBooks"] });
  const pyq = retrieveContext(query, 2, { ...baseFilters, source_types: ["PYQ"] });
  const sqp = retrieveContext(query, 2, { ...baseFilters, source_types: ["SQP"] });
  const markingScheme = retrieveContext(query, 2, { ...baseFilters, source_types: ["MarkingScheme"] });
  const curriculum = retrieveContext(query, 1, { ...baseFilters, source_types: ["Curriculum"] });
  const fallback = retrieveContext(query, 3, baseFilters);

  const context = mergeUniqueContext(textbooks, pyq, sqp, markingScheme, curriculum, fallback).slice(0, 10);
  const contextText = formatContext(context);

  const prompt = `
You are preparing a Class 10 CBSE question/paper item in Markdown.
Use all relevant source categories when available:
- TextBooks for core content accuracy (highest priority)
- PYQ for repeated question patterns and phrasing
- SQP for likely paper pattern and style
- MarkingScheme for answer structure and marks allocation
- Curriculum for syllabus/weightage alignment

Constraints:
- Subject: ${subject || "Not specified"}
- Section: ${section || "Not specified"}
- Marks: ${marks !== undefined && marks !== null ? marks : "Not specified"}
- Difficulty: ${difficulty || "Not specified"}
- Question Type: ${question_type || "Not specified"}
- Follow marking-scheme-compatible wording and expected answer depth.

Retrieved Context:
${contextText}

Instruction:
${query}

Return valid Markdown only with these headings:
## Question
## Marks
## Expected Answer Points
## Marking Scheme Guidance
## Pattern Rationale (PYQ/SQP)
## Source Notes

In Source Notes, reference context items like [1], [2] and mention source type.
`;

  return generateText(prompt);
}

export async function generatePaper(payload: {
  subject: string;
  full_portion?: boolean;
  chapters?: string[];
  marks_options?: number[];
  difficulty?: string;
  question_type?: string;
  additional_instructions?: string | null;
}): Promise<{ paper: NormalizedPaper; markdown: string; html: string }> {
  const subject = payload.subject;
  const fullPortion = payload.full_portion ?? true;
  const chapters = payload.chapters ?? [];
  const marksOptions = Array.from(new Set((payload.marks_options ?? [1, 2, 3, 5]).map(Number))).sort((a, b) => a - b);
  const difficulty = payload.difficulty ?? "moderate";
  const questionType = payload.question_type ?? "board-mix";
  const additionalInstructions = payload.additional_instructions ?? "";

  const chapterClause = fullPortion ? "all prescribed chapters" : chapters.join(", ");
  const query =
    `Create a full CBSE Class 10 ${subject} question paper using chapters: ${chapterClause}. ` +
    `Include marks only from ${JSON.stringify(marksOptions)}. Difficulty ${difficulty}. Type ${questionType}.`;

  const baseFilters = { subject };
  const textbooks = retrieveContext(query, 8, { ...baseFilters, source_types: ["TextBooks"] });
  const pyq = retrieveContext(query, 5, { ...baseFilters, source_types: ["PYQ"] });
  const sqp = retrieveContext(query, 5, { ...baseFilters, source_types: ["SQP"] });
  const markingScheme = retrieveContext(query, 5, { ...baseFilters, source_types: ["MarkingScheme"] });
  const curriculum = retrieveContext(query, 3, { ...baseFilters, source_types: ["Curriculum"] });
  const fallback = retrieveContext(query, 4, baseFilters);

  const context = mergeUniqueContext(textbooks, pyq, sqp, markingScheme, curriculum, fallback).slice(0, 20);
  const contextText = formatContext(context);

  const prompt = `
You are an expert CBSE Class X paper setter.
Use the retrieved context to produce a board-style paper with realistic structure and phrasing.
Strictly consider source priorities:
1) TextBooks content correctness
2) PYQ repeat patterns
3) SQP paper style
4) MarkingScheme answer depth and distribution
5) Curriculum/weightage balance

Teacher selection:
- Subject: ${subject}
- Full Portion: ${fullPortion}
- Chapters: ${JSON.stringify(chapters)}
- Allowed Marks per question: ${JSON.stringify(marksOptions)}
- Difficulty: ${difficulty}
- Question type bias: ${questionType}
- Additional instructions: ${additionalInstructions}

Retrieved context:
${contextText}

Return ONLY valid JSON with schema:
{
  "title": "CBSE Board Examination - Class X",
  "subject": "<subject>",
  "time_allowed": "3 Hours",
  "max_marks": "<number>",
  "instructions": ["..."],
  "sections": [
    {
      "name": "Section A",
      "questions": [
        {
          "qno": 1,
          "marks": 1,
          "text": "...",
          "options": ["...", "..."],
          "passage": "...",
          "case_study": "...",
          "sub_questions": [{"sub_qno": "a", "text": "...", "marks": 2}]
        }
      ]
    }
  ],
  "source_notes": ["cite source categories and rationale in short bullets"]
}

Rules:
- Never produce dangling references like "following" without options/list.
- If question asks for passage/case study, include full passage/case_study field.
- Use options field for MCQ questions.
- Keep JSON valid and complete.
`;

  const raw = await generateText(prompt, "You are a CBSE question paper generator.", true);
  const extracted = extractJson(raw);
  let parsed: NormalizedPaper | null = extracted ? normalizePaperSchema(extracted, subject) : null;

  if (parsed && paperHasMissingArtifacts(parsed)) {
    const retryRaw = await generateText(
      prompt + "\nFix missing artifacts and regenerate complete JSON.",
      "You are a CBSE question paper generator.",
      true,
    );
    const retryExtracted = extractJson(retryRaw);
    if (retryExtracted) {
      parsed = normalizePaperSchema(retryExtracted, subject);
    }
  }

  if (!parsed) {
    parsed = {
      title: "CBSE Board Examination - Class X",
      subject,
      time_allowed: "3 Hours",
      max_marks: "80",
      instructions: ["Unable to parse model JSON. Regenerate the paper."],
      sections: [
        {
          name: "Generated Content",
          questions: [
            {
              qno: 1,
              marks: 0,
              text: raw,
              options: [],
              sub_questions: [],
            },
          ],
        },
      ],
      source_notes: ["Fallback output due to parsing issue."],
    };
  }

  const markdown = buildMarkdown(parsed);
  const html = buildPrintableHtml(markdown);
  return { paper: parsed, markdown, html };
}
