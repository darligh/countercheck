# CounterCheck (Netlify 배포 패키지)

Consensus식 **'근거 선검색 → AI 반대 근거 검증'** 구조를 최소 파일로 구현한 CounterCheck 배포용 폴더입니다.

## 폴더 구조

- `index.html` — 시안 1 기반 프론트엔드 화면 (Netlify 서버리스 연결 + 로컬 fallback 내장)
- `netlify.toml` — Netlify 함수 및 `data/**` 포함 설정
- `data/failures.json` — 실패 사례 DB (여기에 사례를 추가하면 검색 범위가 넓어집니다)
- `netlify/functions/check.mjs` — 사례 검색 + Netlify AI Gateway를 통한 Gemini 호출 함수 (`/.netlify/functions/check`)

## Netlify 배포

이 저장소를 Netlify에 연결하면 `netlify.toml`의 설정으로 사이트와 함수가 배포됩니다. AI Gateway가 활성화된 프로젝트에서는 Netlify가 실행 시 Gemini 인증을 구성하므로 별도의 API 키를 설정하지 않습니다.

기본 모델은 `gemini-3.8-flash`입니다. 다른 AI Gateway 지원 Gemini 모델을 사용하려면 `GEMINI_MODEL`을 지정합니다. AI 분석을 사용할 수 없으면 검색한 실패 사례만 표시합니다.
