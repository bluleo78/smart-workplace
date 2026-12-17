#!/usr/bin/env sh
# pre-commit.sh 변경분 기반 gradle 선택 로직 검증.
# PRECOMMIT_CHANGED_FILES(변경 파일 주입) + PRECOMMIT_DRY_RUN(실제 gradle/E2E skip, 도출 명령만 출력)
# 으로 케이스별 --tests 도출 결과를 단언한다. 실제 gradle 은 돌리지 않으므로 빠르다.
#
# 사용: 리포지토리 루트에서 `sh scripts/husky/pre-commit.test.sh`

set -e
cd "$(dirname "$0")/../.."  # repo 루트로 이동(스크립트가 루트 기준 상대경로 사용)

SCRIPT="scripts/husky/pre-commit.sh"
. scripts/husky/test-helpers.sh

# run_case <설명> <CHANGED> <기대substring> <금지substring(선택)>
run_case() {
  check "$1" "$(PRECOMMIT_DRY_RUN=1 PRECOMMIT_CHANGED_FILES="$2" sh "$SCRIPT" 2>&1 || true)" "$3" "${4:-}"
}

# 1) 테스트 파일 변경 → 그 클래스 자신
run_case "테스트 파일 변경 → 자기 클래스 --tests" \
  "apps/workplace-api/src/test/java/com/workplace/auth/service/AuthServiceTest.java" \
  '--tests "*AuthServiceTest"'

# 2) 메인 파일 변경 → 이름 규칙 매칭 테스트를 파일시스템에서 검색
run_case "메인 파일 변경 → 매칭 테스트 도출" \
  "apps/workplace-api/src/main/java/com/workplace/auth/service/AuthService.java" \
  '--tests "*AuthServiceTest"'

# 2a) pre-commit.sh 의 ARCH_DIR 가 실제 ArchUnit 패키지 폴더를 가리키는지(build.gradle.kts archTestPattern 과 같은 패키지) —
#     패키지가 옮겨지면 ArchUnit 변경분이 test --tests 로 가 0건 통과하므로 여기서 먼저 깨지게 한다(WP-2994)
ARCH_DIR=$(sed -n 's/^ARCH_DIR="\(.*\)"$/\1/p' "$SCRIPT")
if [ -n "$ARCH_DIR" ] && [ -f "${ARCH_DIR}ArchUnitIsolationArchTest.java" ] && grep -q "\"com.workplace.architecture.\*\"" apps/workplace-api/build.gradle.kts; then
  check "ARCH_DIR 가 ArchUnit 패키지 폴더" "ok" "ok"
else
  check "ARCH_DIR 가 ArchUnit 패키지 폴더" "ARCH_DIR=$ARCH_DIR" "ArchUnitIsolationArchTest 가 있는 폴더"
fi

# 2b) ArchUnit 테스트(architecture 패키지) 변경 → test 가 아닌 archTest --tests 로(WP-2994 — test 는 이 패키지를 빼 0건 통과한다)
run_case "ArchUnit 테스트 변경 → archTest --tests" \
  "apps/workplace-api/src/test/java/com/workplace/architecture/JacksonArchTest.java" \
  'archTest --tests "*JacksonArchTest"' \
  'test --tests'

# 2c) 일반 테스트 + ArchUnit 테스트 함께 → test·archTest 각각 자기 패턴만
run_case "일반·ArchUnit 테스트 함께 → test·archTest 나눠서" \
  "apps/workplace-api/src/test/java/com/workplace/auth/service/AuthServiceTest.java
apps/workplace-api/src/test/java/com/workplace/architecture/JacksonArchTest.java" \
  'test --tests "*AuthServiceTest" archTest --tests "*JacksonArchTest"'

# 3) 메인 파일 변경 + 매칭 테스트 없음 → compile/format 만 (--tests 없음)
run_case "매칭 테스트 없는 메인 변경 → compile 만" \
  "apps/workplace-api/src/main/java/com/workplace/calendar/CalendarPalette.java" \
  'compile/format 만' \
  '--tests'

# 4) api 비-Java(마이그레이션) 변경 → compile/format 만
run_case "마이그레이션 변경 → compile 만" \
  "apps/workplace-api/src/main/resources/db/migration/V999__x.sql" \
  'api 비-Java 변경'

# 5) web 만 변경(api 무변경) → gradle skip
run_case "web 만 변경 → gradle skip" \
  "apps/workplace-web/src/pages/mail/MailInboxPage.tsx" \
  'workplace-api 변경 없음 — gradle skip'

# 5b) 추상 베이스 테스트(@Test 없음) 변경 → vacuous green 회피: --tests 없이 compile-only
run_case "추상 베이스 테스트 변경 → compile 만(--tests 없음)" \
  "apps/workplace-api/src/test/java/com/workplace/support/IntegrationTestBase.java" \
  'compile' \
  '--tests'

# 6) 테스트 파일 2개 변경 → 둘 다 도출(중복/누적 확인)
run_case "테스트 파일 2개 → 둘 다 --tests" \
  "apps/workplace-api/src/test/java/com/workplace/auth/service/AuthServiceTest.java
apps/workplace-api/src/test/java/com/workplace/user/service/UserServiceTest.java" \
  '--tests "*UserServiceTest"'

# 7) mail 도메인 페이지 변경 → (변경 전에는 WEB_DOMAINS_RE 밖이라 전체 E2E였으나) 이제 도메인 한정 실행
run_case "mail 페이지 변경 → 도메인 한정(전체 E2E 아님)" \
  "apps/workplace-web/src/pages/mail/MailInboxPage.tsx" \
  "도메인 한정 변경 감지" \
  "공유 영역/매핑 외 변경 감지"

# 8) 여전히 톱레벨 flat 페이지(HomePage 등)는 매핑 모호 → 전체 E2E
run_case "톱레벨 flat 페이지 변경 → 전체 E2E 유지" \
  "apps/workplace-web/src/pages/HomePage.tsx" \
  "공유 영역/매핑 외 변경 감지"

# 9) 공유영역(components/lib/hooks/types) 변경 → dry-run 에서는 그래프 계산 스킵 안내만
run_case "공유영역 변경 → dry-run 에서 그래프 계산 예정 안내" \
  "apps/workplace-web/src/components/ui/button.tsx" \
  "affected-domains.mjs 로 영향 도메인 계산 예정"

# 10) config 파일(main.tsx) 변경 → 여전히 무조건 전체 E2E
run_case "main.tsx 변경 → 전체 E2E(config 취급 유지)" \
  "apps/workplace-web/src/main.tsx" \
  "전체 E2E 실행"

# 11) web 변경 → vitest 단위 테스트 실행 (WP-79)
run_case "web 변경 → vitest 실행" \
  "apps/workplace-web/src/lib/notifGrouping.ts" \
  "vitest 단위 테스트 실행"

# 11-2) web 변경 → e2e 타입 검사 알림 (WP-1835 — e2e 목 타입 어긋남을 커밋 전에)
run_case "web 변경 → e2e 타입 검사" \
  "apps/workplace-web/src/lib/notifGrouping.ts" \
  "e2e 타입 검사(tsconfig.e2e.json)"
run_case "공용 스키마만 변경 → e2e 타입 검사(e2e 가 스키마 타입을 가져온다)" \
  "packages/wiki-editor-schema/src/index.ts" \
  "e2e 타입 검사(tsconfig.e2e.json)"
run_case "api 만 변경 → e2e 타입 검사 없음" \
  "apps/workplace-api/src/main/java/com/workplace/auth/service/AuthService.java" \
  '--tests "*AuthServiceTest"' \
  "e2e 타입 검사"

# e2e 공용 fixture 변경 → 전체 E2E
run_case "e2e fixture 변경 → 전체 E2E" \
  "apps/workplace-web/e2e/fixtures/wiki-mock.ts" \
  '전체 E2E'

# 12) api 만 변경 → vitest 미실행
run_case "api 만 변경 → vitest 미실행" \
  "apps/workplace-api/src/main/java/com/workplace/auth/service/AuthService.java" \
  '--tests "*AuthServiceTest"' \
  "vitest 단위 테스트 실행"

# 13) 비코드만(문서·릴리스 노트) → 회귀 skip — 규칙은 pre-push 와 공유(noncode.sh, WP-446)
run_case "docs·releases 노트만 → skip" \
  "docs/ops/release.md
releases/0.9.0.md" \
  "비코드 변경만 감지" \
  "vitest"

# 13b) 버린 릴리스 기록만 → 회귀 skip (WP-1349)
run_case "버린 릴리스 기록만 → skip" \
  "deploy/release/abandoned-releases.json" \
  "비코드 변경만 감지" \
  "vitest"

# 14) 공유영역의 단위 테스트 파일만 변경 → vitest 만, E2E skip (WP-968 — 전엔 ALL 폴백으로 전체 E2E 35분)
run_case "lib 단위 테스트 파일만 → E2E skip" \
  "apps/workplace-web/src/lib/pluginGuide.test.ts" \
  "단위 테스트 파일뿐 — E2E skip" \
  "affected-domains.mjs"

# 15) 평탄 페이지 옆 컴포넌트 테스트·vitest 셋업·scripts 테스트만 → 전체 E2E 로 빠지지 않음
run_case "컴포넌트 테스트·셋업·scripts 테스트만 → E2E skip" \
  "apps/workplace-web/src/pages/HomePage.test.tsx
apps/workplace-web/src/test/setup.ts
apps/workplace-web/scripts/affected-domains.test.mjs" \
  "단위 테스트 파일뿐 — E2E skip" \
  "전체 E2E"

# 16) 테스트 파일과 그 소스가 함께 바뀌면 소스 기준으로 지금처럼 고른다
run_case "테스트+소스 함께 → 소스 기준 그래프 선택" \
  "apps/workplace-web/src/lib/pluginGuide.test.ts
apps/workplace-web/src/lib/pluginGuide.ts" \
  "affected-domains.mjs 로 영향 도메인 계산 예정: apps/workplace-web/src/lib/pluginGuide.ts" \
  "단위 테스트 파일뿐"

# 17) 게이트 훅 스크립트 변경 → 훅 셸 테스트(WP-1208)
run_case "훅 스크립트 변경 → 훅 셸 테스트" "scripts/husky/gate-scope.sh" "훅 셸 테스트 실행"
run_case "훅 밖 변경 → 훅 셸 테스트 없음" "apps/workplace-web/src/lib/a.ts" "vitest" "훅 셸 테스트"

# 18) 매뉴얼 — 도구(docs/manual/scripts/)·도움말 묶음 플러그인(scripts/vite-manual-help.*)이 바뀌면 test:manual·test:scripts,
#     docs/manual/ 아래가 하나라도 바뀌면 manual:check(그림 낡음·링크·id). 둘 다 비코드 판정(그 뒤 skip)보다 먼저 돈다.
run_case "매뉴얼 lib 변경 → 매뉴얼·scripts 테스트" "docs/manual/scripts/lib/help-markup.mjs" "매뉴얼 도구 변경 — pnpm test:manual"
run_case "매뉴얼 lib 변경 → manual:check" "docs/manual/scripts/lib/help-markup.mjs" "pnpm manual:check"
run_case "플러그인이 쓰지 않는 lib 변경 → 매뉴얼 테스트·manual:check" "docs/manual/scripts/lib/capture-kit.mjs" "매뉴얼 도구 변경 — pnpm test:manual · pnpm test:scripts"
run_case "플러그인이 쓰지 않는 lib 변경 → manual:check 뒤 비코드 skip" "docs/manual/scripts/lib/capture-kit.mjs" "비코드 변경만 감지" "gradle 단계"
run_case "플러그인이 쓰는 lib 변경 → 비코드로 끝나지 않는다" "docs/manual/scripts/lib/help-markup.mjs" "pnpm manual:check" "비코드 변경만 감지"
run_case "매뉴얼 lib 밖 도구 변경 → 매뉴얼 테스트 뒤 비코드 skip" "docs/manual/scripts/capture.mjs" "매뉴얼 도구 변경 — pnpm test:manual"
run_case "매뉴얼 lib 밖 도구만 → 비코드(E2E·gradle 없음)" "docs/manual/scripts/capture.mjs" "비코드 변경만 감지" "gradle 단계"
run_case "도움말 묶음 플러그인 변경 → scripts 테스트" "scripts/vite-manual-help.mjs" "매뉴얼 도구 변경 — pnpm test:manual · pnpm test:scripts" "pnpm manual:check"
run_case "매뉴얼 장 원고·도움말 그림만 → manual:check" "docs/manual/user/01-start.md
docs/manual/help-figures/user/a-1.png" "매뉴얼 변경 — pnpm manual:check 실행" "test:manual"
run_case "매뉴얼 장 원고만 → manual:check 뒤 비코드 skip" "docs/manual/operator/01-start.md" "비코드 변경만 감지"
run_case "매뉴얼 밖 문서만 → manual:check 없음" "docs/ops/release.md" "비코드 변경만 감지" "manual:check"

finish
