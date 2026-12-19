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
      return { statusCode: 400, headers, body: JSON.stringify({ error: "검증할 계획을 5자 이상 입력해 주세요." }) };
    }
    if (idea.length > 1200) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "입력은 1,200자 이내로 줄여 주세요." }) };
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
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    // 1단계: 사서 역할 (실시간 웹 검색으로 반대 근거 + 실제 URL 수집)
    let webEvidenceText = "";
    let webSources = [];
    try {
      const searchRes = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          tools: [{ google_search: {} }],
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `다음 계획의 실제 실패 사례, 무료 대체재, 경쟁 서비스, 현실적 제약(약관·시장·비용·수요)을 반대 근거 중심으로 3~5개 찾아 핵심 사실만 짧게 정리해 줘.\n계획: ${idea}`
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
      // 웹 검색이 실패해도 내부 DB 기준으로 2단계 계속 진행
    }

    const internalEvidence =
      matchedCases.length > 0
        ? matchedCases
            .map(
              (c) =>
                `[${c.id}] (${c.category || c.axis || "일반"}, ${c.sourceUrl ? "외부 출처 있음" : "내부 기준"}) ${c.title}: ${c.summary} (교훈: ${c.lesson})`
            )
            .join("\n")
        : "일치하는 내부 실패 사례 없음";

    const webRefList =
      webSources.length > 0
        ? webSources.map((w, i) => `[W${i + 1}] ${w.title} (${w.url})`).join("\n")
        : "실시간 웹 출처 없음";

    const systemPrompt = `너는 실행 전 반대 근거와 실패 가능성을 검증하는 전문 분석 도구 'CounterCheck'다.

[분석 원칙]
- 인사, 응원, 위로, 감정 표현, 역할극 말투를 절대 쓰지 않는다.
- 장점·칭찬·낙관적 전망을 쓰지 않는다.
- 제공된 [내부 실패 사례]는 [F001] 형태로, [웹 출처 목록]은 [W1] 형태로 정확히 인용한다.
- 근거가 없는 주장에는 반드시 evidenceType을 "미확인"으로 표시하고 추측을 사실처럼 쓰지 않는다.
- Pre-Mortem(사전 부검)은 "6개월 뒤 이 계획이 이미 실패했다"고 가정하고 가장 현실적인 붕괴 시나리오를 쓴다.
- 반증 조건(Kill Criteria)은 애매한 표현 대신 반드시 숫자·기한이 들어간 중단 기준으로 작성한다.
- 반드시 아래 JSON 형식으로만 응답한다.

{
  "verdict": "보류 권고" | "조건부 수정" | "근거 부족",
  "verdictReason": "1~2문장 요약 근거",
  "preMortem": {
    "headline": "실패 시나리오 한 줄 제목",
    "narrative": "6개월 뒤 실패했다고 가정했을 때의 구체적 인과관계 (2~3문장)"
  },
  "assumptions": [
    {
      "claim": "이 계획이 성공하려면 참이어야 하는 핵심 가정",
      "impact": "high" | "med" | "low",
      "uncertainty": "high" | "med" | "low",
      "evidenceType": "외부 출처" | "내부 기준" | "미확인",
      "refId": "F001 또는 W1 또는 빈 문자열"
    }
  ],
  "findings": [
    {
      "id": "F001 또는 W1 또는 빈 문자열",
      "axis": "수요·시장" | "제품·기술" | "수익·운영",
      "title": "반대 근거 제목",
      "severity": "high" | "med" | "low",
      "evidenceType": "외부 출처" | "내부 기준" | "미확인",
      "detail": "구체적 실패 메커니즘과 근거"
    }
  ],
  "firstBreak": {
    "id": "F001 또는 W1 또는 빈 문자열",
    "title": "가장 먼저 무너질 지점",
    "detail": "무너지는 순서와 최소 수정 기준"
  },
  "killCriteria": [
    {
      "metric": "측정할 지표",
      "threshold": "이 숫자 미만/초과면 중단 (예: 유효 신청 3건 미만)",
      "window": "측정 기한 (예: 48시간)"
    }
  ],
  "experiment": "1~3일 안에 최소 비용으로 핵심 가정을 반증해 보는 실험 1가지"
}`;

    const summaryRes = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        generationConfig: { responseMimeType: "application/json" },
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `[검증 대상 계획]\n${idea}\n\n[내부 실패 사례]\n${internalEvidence}\n\n[웹 출처 목록]\n${webRefList}\n\n[실시간 웹 검색 근거]\n${webEvidenceText || "웹 검색 결과 없음"}`
              }
            ]
          }
        ]
      })
    });

    if (!summaryRes.ok) {
      let apiError = "";
      try {
        const errJson = await summaryRes.json();
        apiError = (errJson && errJson.error && errJson.error.message) ? errJson.error.message : "";
      } catch (_) {}
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          mode: "local-api-fallback",
          apiStatus: summaryRes.status,
          apiError: apiError.slice(0, 300),
          modelUsed: model,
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
