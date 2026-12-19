# CounterCheck (Netlify 배포 패키지)

Consensus식 **'근거 선검색 → AI 반대 근거 검증'** 구조를 최소 파일로 구현한 CounterCheck 배포용 폴더입니다.

## 폴더 구조

- `index.html` — 시안 1 기반 프론트엔드 화면 (Netlify 서버리스 연결 + 로컬 fallback 내장)
- `netlify.toml` — Netlify 함수 및 `data/**` 포함 설정
- `data/failures.json` — 실패 사례 DB (여기에 사례를 추가하면 검색 범위가 넓어집니다)
- `netlify/functions/check.js` — 사례 검색 + Gemini API 호출 함수

## Netlify 배포 순서 (무료 티어)

1. 이 폴더 안의 파일들을 GitHub 새 저장소에 업로드합니다.
2. Netlify 로그인 후 **Add new site → Import an existing project**로 해당 저장소를 연결합니다.
3. **Site configuration → Environment variables**에서 아래 변수를 추가합니다.
   - Key: `GEMINI_API_KEY`
   - Value: Google AI Studio에서 발급받은 API 키
   - *(선택)* Key: `GEMINI_MODEL` / Value: `gemini-2.5-flash`
4. **Deploys → Trigger deploy → Deploy site**를 누르면 연결 완료입니다.

## 주의사항

- `GEMINI_API_KEY`는 절대 `index.html`이나 GitHub 코드에 적지 말고 Netlify 환경 변수에만 저장하세요.
- 무료 한도 보호를 위해 초기에는 링크를 지인 위주로 공유하고, 유료 API 결제는 보호자 동의 없이 연결하지 않는 것을 권장합니다.
