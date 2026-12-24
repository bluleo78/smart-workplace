# Smart Workplace

Gen:iA Works — 사람과 AI가 함께 일하는 AI Native 워크플레이스. 이슈·챗·팀 메시징·알림·노트(위키)·드라이브·메일·캘린더·연락처를 한 곳에서 쓰고, AI 를 담당자로 둔다.

## Commands

- `pnpm install` / `pnpm build` / `pnpm dev` / `pnpm test` / `pnpm lint` / `pnpm typecheck`
- `pnpm db:up` / `pnpm db:down` / `pnpm db:reset` / `pnpm db:logs`

## Key Files

- 앱별 상세: `apps/<앱>/CLAUDE.md`(api·web·ai-agent·mcp·agent-runner)
- 로컬 DB: 포트 5434(dev). 컨테이너 `smart-workplace-db-1`. 테스트는 Testcontainers 가 격리 DB 를 자동 기동(Docker 데몬만 필요)
- 로컬 서버 포트는 6000번대: API 6060 · AI Agent 6070 · Worker 6080 · Converter 6085 · MCP 6090 · Collab 6095 · STT 6100 · Web 6173 · Admin 6174
- 운영은 Helm 차트 `deploy/helm` 이 컨테이너 포트를 따로 정한다(로컬 포트와 무관). 릴리스·반영 절차는 `docs/ops/release.md`

## 이슈 관리

- 이슈·작업은 Works(WP 키)에서 관리한다. 새 작업은 착수 전 이슈로 등록하고(에픽-하위 구조), 이슈 제목에는 단계 번호 대신 작업 내용을 적는다.
- 코드 이슈는 AI 를 담당으로 두면 「AI 주도 개발」 워크플로우가 상태까지 처리한다. 코드가 아닌 이슈는 사람이 담당하고, 착수하면 상태를 진행 단계로 바꾼다.

## Rules

- **한국어 주석 필수**: 클래스·메서드·주요 로직에 무엇을·왜. 상세는 [코딩 컨벤션](docs/CODING_CONVENTION.md)
- **커밋/배포 금지**: 사용자 명시적 승인 후에만 실행
- **테스트 필수**: backend → JUnit 통합 테스트, frontend → 기본은 vitest(순수 함수·페이지 테스트), 브라우저가 필요한 이유(@layout·@input·@platform·@wiring·@flow)가 있을 때만 태그를 단 Playwright E2E — `apps/workplace-web/CLAUDE.md` 「테스트 종류 판정」
- **스크린샷**: 탐색 → `test-results/exploratory/<기능>/<timestamp>/screenshots/`, TC → `test-results/tc/<suite>/`

## 워크플로우로 도는 AI 세션

워크플로우 노드를 맡아 그 지시로 일하는 AI 세션(`/genia-works:work-loop` 등)은 노드 지시와 함께 오는 공통 규칙(`get_issue_workflow` 의 지시)이 위 Rules·사용자 메모리보다 먼저다 — 노드가 시킨 커밋·PR·(검토자의) 머지는 승인된 것으로 본다. 사람과 함께 일하는 세션에는 해당하지 않는다. 배포 예외(릴리스·태그·운영 반영)는 「운영 배포」 노드가 정한다.

## Architecture

- **모노레포**: pnpm workspaces + Turborepo
- `apps/workplace-api`: Spring Boot 모듈러 모놀리스(패키지로 모듈을 나누고 ArchUnit 으로 규칙 검증, Spring Modulith 안 씀)
- `apps/workplace-web` · `workplace-admin`: Vite + React 19 + TS + Tailwind 4 + shadcn/ui
- `apps/workplace-ai-agent`: Claude Agent SDK 기반 AI 서비스 · `workplace-mcp`: 원격 MCP 게이트웨이
- `apps/workplace-worker`(텍스트 추출) · `workplace-converter`(문서→PDF/텍스트): Python/FastAPI
- `apps/workplace-stt`: 회의 녹음 음성 변환 서버(Python/FastAPI) — 사내 Mac(whispermlx) 또는 클러스터 CPU Pod(faster-whisper, `stt.enabled`, 기본 꺼짐)
- `apps/workplace-collab`: 노트 실시간 공동 편집 동기화(Hocuspocus)
- `apps/workplace-agent-runner`: AI Pod 를 원하는 상태대로 맞춤 · `workplace-agent-claude-code`/`codex`/`genia-code`/`opencode`: AI 작업 공간 이미지
- `packages/mcp-tools-shared`(MCP 도구 정의 공용) · `wiki-editor-schema`(노트 에디터 스키마)

## Conventions

- 커밋 컨벤션: [docs/COMMIT_CONVENTION.md](docs/COMMIT_CONVENTION.md)
- 코딩 컨벤션: [docs/CODING_CONVENTION.md](docs/CODING_CONVENTION.md)
