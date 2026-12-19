import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GoogleGenAI } from "@google/genai";

function readCases() {
  return JSON.parse(readFileSync(join(process.cwd(), "data", "failures.json"), "utf8"));
}

function jsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}

function findRelevantCases(query, cases, topK = 4) {
  const lower = query.toLowerCase();
  const compact = lower.replace(/\s+/g, "");
  return cases
    .map((item) => {
      let score = 0;
      const hits = [];
      for (const tag of item.tags || []) {
        if (lower.includes(tag.toLowerCase())) {
          score += 2;
          hits.push(tag);
        }
      }
      const titleKey = (item.title || "").replace(/\s+/g, "").slice(0, 4).toLowerCase();
      if (titleKey && compact.includes(titleKey)) score += 1;
      return { ...item, score, hits };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

export default async (request) => {
  if (request.method === "GET") {
    try {
      return jsonResponse({ cases: readCases() });
    } catch {
      return jsonResponse({ error: "사례 DB를 읽지 못했습니다." }, 500);
    }
  }

  if (request.method !== "POST") {
    return jsonResponse({ error: "Method Not Allowed" }, 405);
  }

  try {
    const body = JSON.parse((await request.text()) || "{}");
    const idea = String(body.idea || "").trim();

    if (idea.length < 5) {
      return jsonResponse({ error: "검증할 아이디어를 5자 이상 입력해 주세요." }, 400);
    }
    if (idea.length > 1000) {
      return jsonResponse({ error: "입력은 1,000자 이내로 줄여 주세요." }, 400);
    }

    const cases = readCases();
    const matchedCases = findRelevantCases(idea, cases);

    const evidenceText =
      matchedCases.length > 0
        ? matchedCases
            .map((c) => `[${c.id}] ${c.title}: ${c.summary} (교훈: ${c.lesson})`)
            .join("\n")
        : "일치하는 내부 실패 사례 없음 (추측으로 채우지 말고 '근거 부족'으로 명시할 것)";

    const systemPrompt = `너는 아이디어·계획의 반대 근거와 실패 가능성을 검증하는 분석 도구 'CounterCheck'다.
- 인사, 응원, 위로, 감정 표현, 역할극 말투를 쓰지 않는다.
- 장점이나 칭찬은 쓰지 않는다.
- 제공된 [참고 실패 사례]가 있으면 반드시 사례 ID([F001] 등)를 인용해서 지적한다.
- 정보가 없는 부분은 추측하지 말고 '확인 필요'로 표시한다.
- 반드시 아래 JSON 형식으로만 응답한다.

{
  "verdict": "보류 권고" | "조건부 수정" | "근거 부족",
  "verdictReason": "1~2문장 요약 근거",
  "preconditions": ["핵심 전제 1 [F001]", "핵심 전제 2"],
  "findings": [
    { "id": "F001", "title": "제목", "severity": "high" | "med" | "low", "detail": "구체적 반대 근거" }
  ],
  "firstBreak": { "id": "F001", "title": "가장 먼저 무너질 지점", "detail": "이유와 보완 기준" },
  "experiment": "1~3일 안에 최소 비용으로 검증할 실험 1가지"
}`;

    let result;
    try {
      const ai = new GoogleGenAI({});
      result = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || "gemini-3.8-flash",
        contents: `[검증 대상 아이디어]\n${idea}\n\n[참고 실패 사례]\n${evidenceText}`,
        config: {
          systemInstruction: systemPrompt,
          responseMimeType: "application/json"
        }
      });
    } catch {
      return jsonResponse({
        mode: "local-api-fallback",
        totalCount: cases.length,
        matchedCases,
        aiSummary: null
      });
    }

    let aiSummary = null;
    try {
      aiSummary = JSON.parse(result.text || "");
    } catch {
      aiSummary = null;
    }

    return jsonResponse({
      mode: aiSummary ? "gemini" : "local-parse-fallback",
      totalCount: cases.length,
      matchedCases,
      aiSummary
    });
  } catch {
    return jsonResponse({ error: "서버 처리 중 오류가 발생했습니다." }, 500);
  }
};
