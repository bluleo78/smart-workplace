# === Stage 1: Build ===
FROM --platform=$BUILDPLATFORM node:22-alpine AS build

RUN corepack enable && corepack prepare pnpm@10.11.0 --activate

WORKDIR /app

# 워크스페이스 설정·lockfile·.npmrc(shamefully-hoist) 먼저 복사 → 의존성 캐싱
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
# pnpm-workspace.yaml 의 patchedDependencies(WP-113) 가 참조 — 없으면 frozen install 이 실패한다
COPY patches ./patches
COPY apps/workplace-web/package.json ./apps/workplace-web/
COPY packages/mcp-tools-shared/package.json ./packages/mcp-tools-shared/
COPY packages/wiki-editor-schema/package.json ./packages/wiki-editor-schema/

RUN pnpm install --frozen-lockfile --filter @smart-workplace/workplace-web...

# 도구 표시 라벨(#879)을 공유 패키지 소스에서 직접 import 한다(빌드 불요 — Vite 가 TS 를 그대로 번들).
# 그 파일만 복사한다 — 공유 도구 핸들러 변경이 웹 이미지 레이어 캐시를 깨지 않게.
COPY packages/mcp-tools-shared/src/tool-labels.ts ./packages/mcp-tools-shared/src/
# 외부 MCP 앱 목록(WP-350, 토큰 발급 안내)도 마찬가지로 소스 한 파일만 직접 import 한다 — import 없는 순수 모듈이라 zod·핸들러가 딸려 오지 않는다.
COPY packages/mcp-tools-shared/src/tool-apps.ts ./packages/mcp-tools-shared/src/
# 이슈 시간 문구 해석·상한(WP-2306)도 같은 방식으로 소스 한 파일만 — import 없는 순수 모듈이다.
COPY packages/mcp-tools-shared/src/duration.ts ./packages/mcp-tools-shared/src/
# 노트 에디터 공용 스키마(WP-284) — 마찬가지로 소스 TS 를 Vite 가 직접 번들한다(빌드 불요).
COPY packages/wiki-editor-schema/src/ ./packages/wiki-editor-schema/src/
COPY apps/workplace-web/ ./apps/workplace-web/
# vite.config 가 import 하는 버전 상수·version.json 헬퍼(WP-439) — 빌드가 tsc -b 로 vite.config.ts 를 타입 검사하므로 .d.mts 선언도 함께 복사한다(없으면 TS7016)
COPY scripts/vite-app-version.mjs scripts/vite-app-version.d.mts ./scripts/
# 도움말 묶음(WP-1504) — vite 플러그인이 빌드 때 매뉴얼 원본으로 /help/ 정적 파일을 만든다(그림 PNG 는 커밋된 생성물).
# 플러그인도 vite.config 가 import 하므로 위와 같이 .d.mts 와 함께 복사한다. 읽는 경로 목록은 플러그인의 MANUAL_HELP_INPUTS 와 같다(테스트가 대조).
COPY scripts/vite-manual-help.mjs scripts/vite-manual-help.d.mts ./scripts/
COPY docs/manual/scripts/lib ./docs/manual/scripts/lib
COPY docs/manual/user ./docs/manual/user
COPY docs/manual/help-figures/user ./docs/manual/help-figures/user
# 앱 안 릴리스 노트(What's New)를 vite glob 으로 번들한다 — 저장소 루트 releases/ (WP-439)
COPY releases ./releases

# 운영 도메인에서 MCP 연결 명령이 localhost 로 안내되지 않도록 빌드 시점에 주입.
# Vite 는 import.meta.env.VITE_* 를 빌드 시점 정적 인라인하므로 런타임 env 로는 불가.
ARG VITE_MCP_URL
ENV VITE_MCP_URL=$VITE_MCP_URL

# 릴리스 버전·커밋(WP-436) — vite 가 빌드 상수(__APP_VERSION__ 등)와 version.json 으로 번들에 박는다.
# VITE_* 가 아닌 일반 env 로 받는다(클라이언트 env 노출 방지). 소스 COPY 뒤에 두어 의존성 레이어 캐시는 지킨다.
ARG APP_VERSION=dev
ARG GIT_SHA=dev
ENV APP_VERSION=$APP_VERSION GIT_SHA=$GIT_SHA

RUN pnpm --filter @smart-workplace/workplace-web build

# === Stage 2: Nginx (DHI 하드닝 런타임, non-root) ===
# distroless nginx — shell 없음, nginx(UID 65532) 유저, 8080 리슨(nonroot 는 <1024 바인드 불가).
# 기본 nginx.conf 가 conf.d/*.conf 를 include 하므로 server 블록만 덮어쓴다(nginx.conf listen 8080).
# ENTRYPOINT/CMD(["nginx"] + ["-g","daemon off;"])는 베이스에 내장 → 재정의 금지.
# 1.29(mainline)는 1.30 stable 이 나온 뒤 DHI 갱신이 멈춰 debian 13.4·CVE 가 쌓였다(WP-1575) — 갱신되는 stable 줄을 쓴다.
FROM dhi.io/nginx:1.30-debian13

COPY --from=build /app/apps/workplace-web/dist /usr/share/nginx/html
COPY apps/workplace-web/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080

# 릴리스 버전·커밋(WP-436) — 빌드 인자가 바뀌어도 위 레이어 캐시가 깨지지 않도록 스테이지 맨 끝에 둔다.
# LABEL 은 이미지 메타데이터로 버전을 식별한다(번들 안의 버전은 빌드 스테이지에서 주입).
ARG APP_VERSION=dev
ARG GIT_SHA=dev
LABEL org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.revision=$GIT_SHA \
      org.opencontainers.image.source=https://gitlab.iacloud.kr/iacloud/smart-workplace
