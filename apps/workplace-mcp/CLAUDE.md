# CLAUDE.md (workplace-mcp)

루트 [CLAUDE.md](../../CLAUDE.md) 와 함께 본다. 본 문서는 workplace-mcp 단독 사항만 다룬다.

## 이 앱의 목적

Smart Workplace 의 **원격 MCP 게이트웨이**. Claude Code 등 외부 MCP 클라이언트가 사용자 PAT(`swp_...`, 사람)
또는 AGENT API 키(`ak_...`, 그 AI 로 동작)로 `POST /mcp` 를 호출하면, 사용자 컨텍스트 도구(이슈/위키/메시징/캘린더/드라이브/메일/알림)를 workplace-api
로 그대로 패스스루한다. Streamable HTTP, stateless(세션 미유지 — 매 요청 새 `McpServer` + `Transport`).

## ⚠️ 무비밀(secretless) 게이트웨이 원칙 — 절대 규칙

이 앱은 **시크릿 환경변수를 갖지 않는다.** `INTERNAL_SERVICE_TOKEN` 류의 서비스 간 공용 시크릿을
**이 앱에 절대 추가하지 않는다.** 인증은 매 호출마다 클라이언트가 보낸 PAT 또는 AI 키를
workplace-api 가 검증한다(`Authorization: Bearer swp_...|ak_...` → workplace-api 의 PAT·API 키 인증 필터).
workplace-mcp 자신은 토큰을 저장·검증하지 않고 그대로 전달(패스스루)만 한다. 유일한 예외는 workplace-api 가
검증에 **성공한** 토큰의 해시를 60초 기억하는 것(`src/mcp/auth-cache.ts`, WP-1013)이다 — 판정은 여전히 workplace-api 가 하고,
원문 토큰·실패 결과는 쥐지 않는다.

- 필요 env 는 `PORT`, `WORKPLACE_API_BASE_URL`, 그리고 비밀값이 아닌 `WORKPLACE_OAUTH_ISSUER`(인가 서버 주소, helm `config.webBaseUrl` — 없으면 요청의 공개 원점) 뿐 (`.env.example` 참고).
- 새 기능이 "서비스 간 신뢰"를 요구하는 것처럼 보이면, workplace-mcp 에 시크릿을 추가하지 말고
  workplace-api 쪽 권한 모델(PAT 스코프 등)로 해결한다. 이 앱이 시크릿을 들고 있으면 탈취 시
  전체 사용자 계정이 위험해지는 단일 실패점이 된다.

## PAT 패스스루 구조

```
클라이언트 --Bearer swp_...--> POST /mcp (workplace-mcp)
                                    │
                          req 마다 새 PatApiClient(token)
                                    │
                                    ▼
                          workplace-api (매 호출 PAT 검증 + 테넌트 바인딩)
```

- `src/mcp/server.ts`: `handleMcpPost` 가 `Authorization: Bearer swp_...|ak_...` 를 파싱 → **모든 요청**에서
  `GET /auth/me` 로 토큰 검증(WP-1013 — 전에는 initialize 만 검증해 가짜 토큰으로 tools/list 가 나갔다) →
  `buildMcpServer(apiBaseUrl, token)` 로 요청별 `McpServer` 구성. 검증은 5초 제한, 401 은 401, 그 밖의 4xx(403 테넌트 권한 등)는
  같은 상태 + 서버 메시지, 응답 없음·5xx 는 503.
- `src/mcp/auth-cache.ts`: 검증 **성공만** 60초 기억한다(토큰 해시 키, 최대 1,000개). 같은 토큰의 동시 검증은 하나로 묶는다. 실패는 기억하지 않는다 — 외부가 보내는
  값이라 쌓으면 메모리 공격 통로가 된다. 검증 자체는 여전히 workplace-api 가 한다(시크릿 없음 원칙 그대로). 폐기된 토큰은 최대 60초
  더 tools/list 를 받을 수 있지만 도구 호출은 workplace-api 가 막는다.
  파드별 메모리라 여러 대면 파드마다 따로 검증한다(`docs/ops/multi-instance.md`).
- `src/index.ts` 의 `listen`: `keepAliveTimeout` 65초·`headersTimeout` 66초 — ingress-nginx upstream keep-alive(60초)보다 길어야
  닫힌 연결 재사용으로 502 가 나지 않는다(WP-1013).
- `src/clients/workplace-api.ts`: `createPatApiClient({ baseURL, token })` — 토큰을 헤더로 단 axios 인스턴스를
  공유 `createSharedToolClient` 에 넘긴 클라이언트. 도구 핸들러는 이 클라이언트만 통해 workplace-api 를 호출한다.
- AI 키(`ak_`) 접속: `swp_`(사람 PAT)와 같은 도구를 같은 방식으로 쓰고, `ak_` 로 접속하면 호출이 그 AI 신원으로 실행된다.
  요청 헤더 `X-On-Behalf-Of-Tenant` 는 **`ak_` 일 때만**
  `/auth/me` 토큰 검증과 모든 도구 호출에 그대로 전달한다(AI 키엔 테넌트가 없어 다중 멤버십 AI 는 이 헤더로 고르고,
  서버가 멤버십을 검증한다. 사람 PAT 의 테넌트는 토큰이 정한다). `/auth/me` 는 AGENT 키도 통과한다.
- OAuth(WP-1685, Claude 앱 커넥터): `swo_`(workplace-api 인가 서버가 발급한 access 토큰)도 PAT 처럼 패스스루한다. 토큰이 없거나 API 가 401 이면
  401 에 `WWW-Authenticate: Bearer resource_metadata="<공개 원점>/.well-known/oauth-protected-resource<MCP 경로>"` 를 단다.
  `src/routes/oauthMetadata.ts` 가 그 보호 리소스 메타데이터(RFC 9728)를 낸다 — 공개 원점은 X-Forwarded-Proto/Host(`trust proxy`)로 만든다.
- 401 은 그대로 클라이언트에 요약 전달(`summarizeError`) — "토큰 만료·폐기" 를 사용자가 바로 알 수
  있게 한다.

## 연결 범위 (WP-350)

기본 `POST /mcp` 는 노출 가능한 도구를 전부 싣는다(기존 연결 그대로). Claude.ai·ChatGPT 는 도구 정의를 전부 읽으므로, 연결 URL 이나 헤더로 범위를 좁힐 수 있다. 구현은 `src/mcp/scope.ts`(파싱·우선순위), `src/tools/index.ts` 의 `selectTools`(도구 선택), `src/mcp/instructions.ts`(서버 instructions).

| 경로 | 노출 |
|---|---|
| `POST /mcp` | 전체 |
| `POST /mcp/readonly` | `kind: 'read'` 도구만 |
| `POST /mcp/x/{apps}` | 쉼표로 고른 앱의 도구 — 예: `/mcp/x/issue,wiki` |
| `POST /mcp/x/{apps}/readonly` | 앱 선택 ∩ 읽기 전용 |

- 앱 이름과 앱별 도구는 공유 패키지 README "앱 분류" 표가 기준이다: `issue` `project` `wiki` `drive` `mail` `messaging` `calendar` `board` `approval` `contacts` `notify` `member` `help`(WP-1510 제품 매뉴얼 `manual`). 여러 앱에 걸친 도구(`read_file`, `list_projects`, `get_project`, `search_members`)는 고른 앱 중 하나만 속해도 실린다.
- 헤더 `X-MCP-Toolsets: issue,wiki` 는 경로에 앱 선택이 **없을 때** 같은 의미다. 경로에 앱 선택(`/x/…`)이 있으면 헤더는 무시한다(합치지 않음). `/mcp/readonly` + 헤더는 헤더 앱 선택 + 읽기 전용이다. 빈 헤더는 없는 것으로 본다.
- 모르는 앱 이름은 HTTP 400 + JSON-RPC 오류 본문(`error.message` 에 사용 가능한 앱 목록, `error.data.availableApps`). 일부만 싣지 않고 전부 거절한다. 인증(401)이 먼저, `/auth/me` 호출 전에 거절한다.
- GET·DELETE 는 모든 경로에서 405(stateless). 인증·토큰 검증은 모든 경로가 같다.
- 서버 `instructions` 는 앱별 도구 안내를 앞에 두고 전체 앱에서도 2,048자 이내(테스트가 강제 — Claude Code tool search 가 그만큼만 쓴다). 고른 앱·로드된 도구만 설명하며 읽기 전용이면 쓰기 문구를 싣지 않는다. 도구 설명과 같이 영어로 쓴다(WP-340 웨이브 5).
- tools/list 응답은 공유 패키지 `toolDefinition()` 출력으로 바꿔 끼운다(`server.ts`, WP-340 웨이브 5) — `$schema`·`execution`·`annotations.title`·정보 없는 제약·`nullAsOmitted` 입력의 null 갈래가 빠진다. 크기 상한(기본 연결 ≤ 1.5만 토큰, 앱당 15개)은 공유 패키지 `tool-naming.test.ts` 가 같은 함수로 재고, `integration.test.ts` 가 실제 응답과 같은지 고정한다. 입력 검증은 `registerTool` 에 넘긴 zod 객체 스키마 그대로라 null 인자도 계속 받는다. 모르는 인자 이름은 SDK 가 지우지 않게 넘기고(공유 `inputSchemaKeepingUnknownArgs`), 핸들러 앞에서 실행 없이 isError + 쓸 수 있는 인자 이름으로 돌려준다(`unknownArgsMessage`, WP-1568).
- 연결 안내(웹 설정 > API 토큰 발급 직후 대화상자)에 같은 예시가 있다. 앱을 추가하거나 경로를 바꾸면 그 문구(`TokenIssueDialog.tsx`)도 고친다.

## 도구 추가 방법

도구 정의(스키마·설명·핸들러)와 REST 경로 매핑은 **공유 패키지 `packages/mcp-tools-shared`** 에 있다(#846). ai-agent 와 같은 정의를 쓰므로 파라미터 이름이 어긋날 수 없다. 이 앱은 인증 헤더(Bearer PAT)가 붙은 axios 인스턴스를 `createSharedToolClient` 에 넘기고, `buildSharedTools` 결과 중 destructive 를 뺀 나머지를 노출한다.

1. 공유 패키지의 해당 도메인 `src/<domain>-tools.ts` 에 도구를 추가한다. `app` 태그(앱 분류 — README 표)는 필수다. 필요한 경로는 `src/tool-client.ts`(인터페이스)와 `src/rest-client.ts`(구현)에 추가한다. 파라미터 이름은 패키지 README 의 명명 규칙을 따른다.
2. PAT 컨텍스트에는 확인 카드가 없다. 공유 도구에는 `kind`(`read`/`write`/`destructive`)가 필수이고, 이 앱은 `destructive` 를 빼고 노출한다(#853, `src/tools/index.ts` 의 `exposableTools`). `kind` 는 노출 여부만 정하고, MCP annotations(`destructiveHint` 등 연산 성격)는 write·destructive 도구의 `hints` 에서 `toolAnnotations()` 가 만든다(WP-342 — 기준은 `mcp-tool.ts` 의 `ToolHints` 주석, 전체 표는 `tool-annotations.test.ts`). 파괴적이거나 대외 발송인 쓰기는 ai-agent 의 `propose_*` 로 만든다.
3. 테스트는 공유 패키지(`<domain>-tools.test.ts`, 스키마 스냅샷 `shared-tools.test.ts`)에 추가한다. 이 앱의 `src/tools/index.test.ts` 는 노출 목록이 공유 정의와 일치하는지, destructive 가 없는지 보고, 노출 이름·kind 를 스냅샷으로 고정한다(새 공유 도구는 이 스냅샷 갱신이 필요하다).
4. 공유 패키지를 바꾼 뒤에는 `pnpm --filter @smart-workplace/mcp-tools-shared build` 를 돌린다. 앱은 공유 패키지의 `dist` 를 import 한다.

## 에이전트 전용 도구 노출 금지

AI 키로 접속하면 그 AI 신원으로 동작하며, 그 AI 신원 전용 도구도 노출할 수 있다(서버 AI 실행 전용 도구는 계속 ai-agent).
이 게이트웨이는 그 밖에 **접속 주체가 자기 권한으로 직접 실행하는 도구만** 노출한다. workplace-ai-agent 의
인-프로세스 MCP 서버(`apps/workplace-ai-agent/src/agent/sdk-mcp-server.ts`)에 존재하는
에이전트 전용/위임 흐름 도구는 여기서 **절대 등록하지 않는다**:

- `propose_*` (제안 생성 — 사람 승인 전 중간 상태를 만드는 도구)
- `submit_response` (에이전트 응답 제출 흐름 전용)
- `unassign_self` (AI 담당자 자진 해제)
- `show_*` (홈/채팅 위젯 렌더링 트리거 — UI 컴포즈 컨텍스트 전용, REST 의미론 아님)

새 도구를 추가할 때 이름이 위 패턴에 해당하면 workplace-mcp 가 아니라 ai-agent 쪽에 두어야
한다는 신호다. `src/tools/index.ts` 상단 주석에도 이 원칙이 명시되어 있다.

## Commands

```bash
pnpm dev          # tsx watch (포트 6090)
pnpm build        # tsc → dist/
pnpm start        # node dist/index.js
pnpm test         # Vitest
pnpm typecheck
pnpm lint
```

## Stack

Node.js 22 + TypeScript(ES2022/NodeNext), Express 4, `@modelcontextprotocol/sdk`(Streamable HTTP
서버), Zod 4, axios, dotenv, Vitest 4 + supertest + nock.

## Ports

- 로컬: 6090 (`PORT` env, 기본값도 6090)
- 운영: K8S(`deploy/helm`) — 컨테이너 7090, 공개 경로 `https://genia-works.iacloud.kr/mcp` 와 내부 호스트(`ingress.mcpHost`)

## Conventions

- **한국어 주석 필수** (루트 코딩 컨벤션 참고)
- ESM(`"type": "module"`), import 시 `.js` 확장자 명시
- 테스트는 대상 파일과 같은 디렉토리에 `.test.ts` 로 둔다
