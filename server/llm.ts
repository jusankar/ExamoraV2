import { GoogleGenAI } from "@google/genai";

let geminiClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Please add or select your API key in the Settings > Secrets panel.",
    );
  }
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return geminiClient;
}

function formatGeminiError(err: unknown): Error {
  const rawMessage = err instanceof Error ? err.message : String(err);

  if (rawMessage.includes("API_KEY_INVALID") || rawMessage.includes("PERMISSION_DENIED")) {
    return new Error(
      "Gemini API authentication failed. Please check or select GEMINI_API_KEY in the Settings > Secrets panel.",
    );
  }
  if (rawMessage.includes("RESOURCE_EXHAUSTED")) {
    return new Error(
      "Gemini API quota exceeded. Please check your GEMINI_API_KEY quota or billing tier in Settings > Secrets.",
    );
  }
  if (rawMessage.includes("UNAVAILABLE") || rawMessage.includes("503")) {
    return new Error(
      "The Gemini model is temporarily experiencing high demand (503). Please wait a few seconds and try again.",
    );
  }

  try {
    const parsed = JSON.parse(rawMessage) as { error?: { message?: string } };
    if (parsed?.error?.message) {
      return new Error(parsed.error.message);
    }
  } catch {
    // Keep original message if not JSON
  }

  return err instanceof Error ? err : new Error(rawMessage);
}

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("503") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("429") ||
    msg.includes("ECONNRESET") ||
    msg.includes("ETIMEDOUT")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callWithRetry<T>(fn: (model: string) => Promise<T>): Promise<T> {
  const models = ["gemini-4-hydrogen", "gemini-4-hydrogen", "gemini-3.5-flash-lite"];
  const delays = [1000, 2000];
  let lastError: unknown;

  for (let i = 0; i < models.length; i++) {
    try {
      return await fn(models[i]);
    } catch (err) {
      lastError = err;
      if (!isRetryableError(err) || i === models.length - 1) {
        break;
      }
      await sleep(delays[i] ?? 2000);
    }
  }

  throw formatGeminiError(lastError);
}

export async function generateText(
  prompt: string,
  systemInstruction = "You are a CBSE question paper generator.",
  jsonMode = false,
): Promise<string> {
  const ai = getGeminiClient();
  return callWithRetry(async (model) => {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        ...(jsonMode ? { responseMimeType: "application/json" } : {}),
      },
    });
    return response.text ?? "";
  });
}

export async function extractPdfAndEvaluate(params: {
  pdfBuffer: Buffer;
  questionPaperText: string;
  maxTotalMarks: number;
}): Promise<{ ocrText: string; evaluationRaw: string }> {
  const { pdfBuffer, questionPaperText, maxTotalMarks } = params;
  const ai = getGeminiClient();

  const evalPrompt = `
You are a strict CBSE Class X evaluator.
Evaluate student answers from the provided answer sheet PDF against the teacher question paper.

Teacher question paper:
${questionPaperText}

Return only valid JSON with this structure:
{
  "ocr_text": "transcribed text of student answers by page",
  "total_marks": <number>,
  "max_marks": ${maxTotalMarks},
  "items": [
    {
      "qno": "1",
      "status": "correct|partial|incorrect",
      "awarded": 0,
      "max_marks": 1,
      "remark": "short reason",
      "symbol": "✓|~|✗"
    }
  ],
  "summary": "1-2 line overall feedback"
}

Rules:
- Keep total_marks as sum(items.awarded).
- Use symbol: correct=✓, partial=~, incorrect=✗
- If an answer is missing, mark incorrect with zero.
`;

  const raw = await callWithRetry(async (model) => {
    const response = await ai.models.generateContent({
      model,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: "application/pdf",
              data: pdfBuffer.toString("base64"),
            },
          },
          { text: evalPrompt },
        ],
      },
      config: {
        systemInstruction:
          "You are a strict CBSE Class X answer sheet evaluator. Read the uploaded PDF carefully and return valid JSON only.",
        responseMimeType: "application/json",
      },
    });
    return response.text ?? "";
  });

  let ocrText = "";
  try {
    const match = raw.match(/\{[\s\S]*\}/);
    if (match) {
      const parsed = JSON.parse(match[0]);
      if (typeof parsed.ocr_text === "string") {
        ocrText = parsed.ocr_text;
      }
    }
  } catch {
    // Caller parses full JSON.
  }

  return { ocrText, evaluationRaw: raw };
}
