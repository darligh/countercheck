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
      return { statusCode: 500, headers, body: JSON.stringify({ error: "?¬ë? DBë¥??½ì? ëª»í–ˆ?µë‹ˆ??" }) };
    }
  }

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const idea = String(body.idea || "").trim();

    if (idea.length < 5) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "ê²€ì¦í•  ê³„íš??5???´ìƒ ?…ë ¥??ì£¼ì„¸??" }) };
    }
    if (idea.length > 1200) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "?…ë ¥?€ 1,200???´ë‚´ë¡?ì¤„ì—¬ ì£¼ì„¸??" }) };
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

    const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    // 1?¨ê³„: ?¬ì„œ ??•  (?¤ì‹œê°???ê²€?‰ìœ¼ë¡?ë°˜ë? ê·¼ê±° + ?¤ì œ URL ?˜ì§‘)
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
                  text: `?¤ìŒ ê³„íš???¤ì œ ?¤íŒ¨ ?¬ë?, ë¬´ë£Œ ?€ì²´ì¬, ê²½ìŸ ?œë¹„?? ?„ì‹¤???œì•½(?½ê?Â·?œì¥Â·ë¹„ìš©Â·?˜ìš”)??ë°˜ë? ê·¼ê±° ì¤‘ì‹¬?¼ë¡œ 3~5ê°?ì°¾ì•„ ?µì‹¬ ?¬ì‹¤ë§?ì§§ê²Œ ?•ë¦¬??ì¤?\nê³„íš: ${idea}`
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
      // ??ê²€?‰ì´ ?¤íŒ¨?´ë„ ?´ë? DB ê¸°ì??¼ë¡œ 2?¨ê³„ ê³„ì† ì§„í–‰
    }

    const internalEvidence =
      matchedCases.length > 0
        ? matchedCases
            .map(
              (c) =>
                `[${c.id}] (${c.category || c.axis || "?¼ë°˜"}, ${c.sourceUrl ? "?¸ë? ì¶œì²˜ ?ˆìŒ" : "?´ë? ê¸°ì?"}) ${c.title}: ${c.summary} (êµí›ˆ: ${c.lesson})`
            )
            .join("\n")
        : "?¼ì¹˜?˜ëŠ” ?´ë? ?¤íŒ¨ ?¬ë? ?†ìŒ";

    const webRefList =
      webSources.length > 0
        ? webSources.map((w, i) => `[W${i + 1}] ${w.title} (${w.url})`).join("\n")
        : "?¤ì‹œê°???ì¶œì²˜ ?†ìŒ";

    const systemPrompt = `?ˆëŠ” ?¤í–‰ ??ë°˜ë? ê·¼ê±°?€ ?¤íŒ¨ ê°€?¥ì„±??ê²€ì¦í•˜???„ë¬¸ ë¶„ì„ ?„êµ¬ 'CounterCheck'??

[ë¶„ì„ ?ì¹™]
- ?¸ì‚¬, ?‘ì›, ?„ë¡œ, ê°ì • ?œí˜„, ??• ê·?ë§íˆ¬ë¥??ˆë? ?°ì? ?ŠëŠ”??
- ?¥ì Â·ì¹?°¬Â·?™ê????„ë§???°ì? ?ŠëŠ”??
- ?œê³µ??[?´ë? ?¤íŒ¨ ?¬ë?]??[F001] ?•íƒœë¡? [??ì¶œì²˜ ëª©ë¡]?€ [W1] ?•íƒœë¡??•í™•???¸ìš©?œë‹¤.
- ê·¼ê±°ê°€ ?†ëŠ” ì£¼ì¥?ëŠ” ë°˜ë“œ??evidenceType??"ë¯¸í™•???¼ë¡œ ?œì‹œ?˜ê³  ì¶”ì¸¡???¬ì‹¤ì²˜ëŸ¼ ?°ì? ?ŠëŠ”??
- Pre-Mortem(?¬ì „ ë¶€ê²€)?€ "6ê°œì›” ????ê³„íš???´ë? ?¤íŒ¨?ˆë‹¤"ê³?ê°€?•í•˜ê³?ê°€???„ì‹¤?ì¸ ë¶•ê´´ ?œë‚˜ë¦¬ì˜¤ë¥??´ë‹¤.
- ë°˜ì¦ ì¡°ê±´(Kill Criteria)?€ ? ë§¤???œí˜„ ?€??ë°˜ë“œ???«ìÂ·ê¸°í•œ???¤ì–´ê°?ì¤‘ë‹¨ ê¸°ì??¼ë¡œ ?‘ì„±?œë‹¤.
- ë°˜ë“œ???„ë˜ JSON ?•ì‹?¼ë¡œë§??‘ë‹µ?œë‹¤.

{
  "verdict": "ë³´ë¥˜ ê¶Œê³ " | "ì¡°ê±´ë¶€ ?˜ì •" | "ê·¼ê±° ë¶€ì¡?,
  "verdictReason": "1~2ë¬¸ì¥ ?”ì•½ ê·¼ê±°",
  "preMortem": {
    "headline": "?¤íŒ¨ ?œë‚˜ë¦¬ì˜¤ ??ì¤??œëª©",
    "narrative": "6ê°œì›” ???¤íŒ¨?ˆë‹¤ê³?ê°€?•í–ˆ???Œì˜ êµ¬ì²´???¸ê³¼ê´€ê³?(2~3ë¬¸ì¥)"
  },
  "assumptions": [
    {
      "claim": "??ê³„íš???±ê³µ?˜ë ¤ë©?ì°¸ì´?´ì•¼ ?˜ëŠ” ?µì‹¬ ê°€??,
      "impact": "high" | "med" | "low",
      "uncertainty": "high" | "med" | "low",
      "evidenceType": "?¸ë? ì¶œì²˜" | "?´ë? ê¸°ì?" | "ë¯¸í™•??,
      "refId": "F001 ?ëŠ” W1 ?ëŠ” ë¹?ë¬¸ì??
    }
  ],
  "findings": [
    {
      "id": "F001 ?ëŠ” W1 ?ëŠ” ë¹?ë¬¸ì??,
      "axis": "?˜ìš”Â·?œì¥" | "?œí’ˆÂ·ê¸°ìˆ " | "?˜ìµÂ·?´ì˜",
      "title": "ë°˜ë? ê·¼ê±° ?œëª©",
      "severity": "high" | "med" | "low",
      "evidenceType": "?¸ë? ì¶œì²˜" | "?´ë? ê¸°ì?" | "ë¯¸í™•??,
      "detail": "êµ¬ì²´???¤íŒ¨ ë©”ì»¤?ˆì¦˜ê³?ê·¼ê±°"
    }
  ],
  "firstBreak": {
    "id": "F001 ?ëŠ” W1 ?ëŠ” ë¹?ë¬¸ì??,
    "title": "ê°€??ë¨¼ì? ë¬´ë„ˆì§?ì§€??,
    "detail": "ë¬´ë„ˆì§€???œì„œ?€ ìµœì†Œ ?˜ì • ê¸°ì?"
  },
  "killCriteria": [
    {
      "metric": "ì¸¡ì •??ì§€??,
      "threshold": "???«ì ë¯¸ë§Œ/ì´ˆê³¼ë©?ì¤‘ë‹¨ (?? ? íš¨ ? ì²­ 3ê±?ë¯¸ë§Œ)",
      "window": "ì¸¡ì • ê¸°í•œ (?? 48?œê°„)"
    }
  ],
  "experiment": "1~3???ˆì— ìµœì†Œ ë¹„ìš©?¼ë¡œ ?µì‹¬ ê°€?•ì„ ë°˜ì¦??ë³´ëŠ” ?¤í—˜ 1ê°€ì§€"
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
                text: `[ê²€ì¦??€??ê³„íš]\n${idea}\n\n[?´ë? ?¤íŒ¨ ?¬ë?]\n${internalEvidence}\n\n[??ì¶œì²˜ ëª©ë¡]\n${webRefList}\n\n[?¤ì‹œê°???ê²€??ê·¼ê±°]\n${webEvidenceText || "??ê²€??ê²°ê³¼ ?†ìŒ"}`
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
    return { statusCode: 500, headers, body: JSON.stringify({ error: "?œë²„ ì²˜ë¦¬ ì¤??¤ë¥˜ê°€ ë°œìƒ?ˆìŠµ?ˆë‹¤." }) };
  }
};
