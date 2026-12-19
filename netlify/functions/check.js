const fs = require("fs");
const path = require("path");

function findRelevantCases(query, cases, topK = 5) {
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

function dedupeSources(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item.url || seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item);
  }
  return out.slice(0, 6);
}

exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json; charset=utf-8"
  };

  if (event.httpMethod === "GET") {
    try {
      const filePath = path.join(process.cwd(), "data", "failures.json");
      const cases = JSON.parse(fs.readFileSync(filePath, "utf8"));
      return { statusCode: 200, headers, body: JSON.stringify({ cases }) };
    } catch (err) {
      return { statusCode: 500, headers, body: JSON.stringify({ error: "사례 DB를 읽지 못했습니다." }) };
    }
  }

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const idea = String(body.idea || "").trim();

    if (idea.length < 5) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "검증할 아이디어를 5자 이상 입력해 주세요." }) };
    }
    if (idea.length > 1000) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "입력은 1,000자 이내로 줄여 주세요." }) };
    }

    const filePath = path.join(process.cwd(), "data", "failures.json");
    const cases = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const matchedCases = findRelevantCases(idea, cases, 5);

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          mode: "local-no-key",
          totalCount: cases.length,
          matchedCases,
          webSources: [],
          aiSummary: null
        })
      };
    }

    const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    // 1단계: 사서 역할 (실시간 웹 검색으로 반대 근거 + 실제 URL 수집)
    let webEvidenceText = "";
    let webSources = [];
    try {
      const searchRes = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tools: [{ google_search: {} }],
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `다음 아이디어의 실패 사례, 무료 대체재, 경쟁 서비스, 현실적 제약(약관·시장·비용·수요)을 반대 근거 중심으로 3~5개 찾아 핵심 사실만 짧게 정리해 줘.\n아이디어: ${idea}`
                }
              ]
            }
          ]
        })
      });
      if (searchRes.ok) {
        const searchData = await searchRes.json();
        webEvidenceText = (searchData?.candidates?.[0]?.content?.parts || [])
          .map((p) => p.text || "")
          .join("\n")
          .trim();
        const chunks = searchData?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        webSources = dedupeSources(
          chunks
            .filter((c) => c.web && c.web.uri)
            .map((c) => ({
              title: c.web.title || c.web.uri,
              url: c.web.uri
            }))
        );
      }
    } catch (_) {
      // 웹 검색이 실패해도 내부 사례 DB 기준으로 2단계 요약 계속 진행
    }

    const internalEvidence =
      matchedCases.length > 0
        ? matchedCases
            .map((c) => `[${c.id}] (${c.category || c.axis || "일반"}) ${c.title}: ${c.summary} (교훈: ${c.lesson})`)
            .join("\n")
        : "일치하는 내부 실패 사례 없음";

    const systemPrompt = `너는 아이디어·계획의 반대 근거와 실패 가능성을 검증하는 분석 도구 'CounterCheck'다.
- 인사, 응원, 위로, 감정 표현, 역할극 말투를 쓰지 않는다.
- 장점이나 칭찬은 쓰지 않는다.
- [내부 실패 사례]가 있으면 반드시 사례 ID([F001] 등)를 인용한다.
- [실시간 웹 검색 근거]가 있으면 구체적인 대체재·수치·제약을 반영한다.
- 근거가 없는 내용은 추측으로 꾸며내지 말고 '확인 필요'로 표시한다.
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

    // 2단계: 요약 AI 역할 (내부 사례 + 웹 검색 근거 -> 구조화 JSON 리포트)
    const summaryRes = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        generationConfig: { responseMimeType: "application/json" },
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `[검증 대상 아이디어]\n${idea}\n\n[내부 실패 사례]\n${internalEvidence}\n\n[실시간 웹 검색 근거]\n${webEvidenceText || "웹 검색 결과 없음"}`
              }
            ]
          }
        ]
      })
    });

    if (!summaryRes.ok) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          mode: "local-api-fallback",
          totalCount: cases.length,
          matchedCases,
          webSources,
          aiSummary: null
        })
      };
    }

    const summaryData = await summaryRes.json();
    const rawText = summaryData?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    let aiSummary = null;
    try {
      aiSummary = JSON.parse(rawText);
    } catch (_) {
      aiSummary = null;
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        mode: aiSummary ? (webSources.length > 0 ? "gemini-search" : "gemini") : "local-parse-fallback",
        totalCount: cases.length,
        matchedCases,
        webSources,
        aiSummary
      })
    };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: "서버 처리 중 오류가 발생했습니다." }) };
  }
};
