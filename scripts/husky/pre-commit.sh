#!/usr/bin/env sh
# pre-commit gate (firehub 패턴 기반)
# - 가벼운 정합성 검사는 항상 실행 (lint-staged)
# - 매뉴얼(docs/manual/·도움말 묶음 플러그인)이 바뀌면 비코드여도 매뉴얼 테스트·manual:check (몇 초, WP-1504)
# - 무거운 회귀(E2E + gradle)는 변경 영역 분석으로 선택 실행
#   - 비코드 단독: skip
#   - workplace-web 공유 영역/매핑 모호: 전체 E2E
#   - 도메인(admin) 단독: 전역 smoke + 해당 도메인 non-smoke
#   - workplace-web 외만 변경: gradle 만
#   - workplace-web 변경 시 vitest 는 페이지 테스트를 뺀 전체 실행(40초 안팎, WP-995)
# - 풀 회귀 안전망은 .husky/pre-push 가 담당
#
# 본 스크립트는 husky 외부에서도 테스트 가능하도록 분리됨.
# 환경변수:
#   PRECOMMIT_CHANGED_FILES — git stage 대신 주입 (테스트용)
#   PRECOMMIT_DRY_RUN       — gradle/E2E 실제 실행 skip

set -e

# 무거운 단계(vitest·E2E·gradle)는 저장소 전역에서 한 번에 하나만 — test-lock.sh 참조 (WP-98)
. "$(dirname "$0")/test-lock.sh"

# without_git_env <명령…> — 훅이 물려받은 git 환경(GIT_DIR·GIT_INDEX_FILE 등)을 끊고 명령을 돌린다.
# 임시 저장소에서 git init·commit 을 부르는 테스트(test:scripts·test:hooks)가 이 값을 물려받으면 그 git 이 이 저장소·인덱스를 건드린다
# (다시 초기화해 core.bare 를 바꾸거나 공유 브랜치에 커밋). 끊을 목록을 한곳에 두어 단계마다 어긋나지 않게 한다(2.5·3.7 단계).
without_git_env() {
  env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE -u GIT_PREFIX -u GIT_OBJECT_DIRECTORY -u GIT_COMMON_DIR "$@"
}

# 1) 변경 파일 목록 (테스트용 주입 우선, 없으면 git stage 에서 추출)
if [ -n "$PRECOMMIT_CHANGED_FILES" ]; then
  CHANGED="$PRECOMMIT_CHANGED_FILES"
else
  CHANGED=$(git diff --cached --name-only --diff-filter=ACMR)
fi

# 2) lint-staged 는 항상 (테스트 주입 모드면 skip — 실제 stage 가 없어 의미 없음)
if [ -z "$PRECOMMIT_CHANGED_FILES" ]; then
  pnpm exec lint-staged
fi

# 2.5) 매뉴얼(docs/manual/) — 비코드 판정보다 먼저 돈다(WP-1504). 장 원고·도움말 그림·lib 밖 도구는 비코드라 아래 3) 에서 끝나므로
# 여기서 돌리지 않으면 아무 검사 없이 커밋된다. 둘 다 Node 만 쓰는 빠른 검사(test:manual·test:scripts 몇 초, manual:check 1초 안팎)라
# 「비코드 커밋은 훅이 빠르게 끝난다」를 해치지 않는다.
# 삭제도 센다 — CHANGED 는 삭제를 빼므로(--diff-filter=ACMR) 3.7 처럼 경로를 따로 본다(지운 장을 가리키는 링크가 남은 채 커밋되지 않게).
# test:scripts 에는 임시 저장소에서 git init·commit·checkout 을 부르는 테스트가 있어 물려받은 git 환경을 끊고 돌린다(without_git_env).
if [ -n "$PRECOMMIT_CHANGED_FILES" ]; then
  MANUAL_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^(docs/manual/|scripts/vite-manual-help\.)' || true)
else
  MANUAL_CHANGED=$(git diff --cached --name-only -- docs/manual/ 'scripts/vite-manual-help.*')
fi
# 매뉴얼 도구(docs/manual/scripts/)·도움말 묶음 플러그인 — 매뉴얼 테스트와 루트 scripts 테스트(플러그인 테스트가 거기 있다).
if printf '%s\n' "$MANUAL_CHANGED" | grep -qE '^(docs/manual/scripts/|scripts/vite-manual-help\.)'; then
  echo "[pre-commit] 매뉴얼 도구 변경 — pnpm test:manual · pnpm test:scripts 실행"
  [ -n "$PRECOMMIT_DRY_RUN" ] || without_git_env sh -c 'pnpm test:manual && pnpm test:scripts'
fi
# docs/manual/ 아래 무엇이든(장 원고·도움말 그림·도구) — manual:check(경로 대조·그림·도움말 id·절 링크·그림 낡음). 오류면 exit 1 로 막는다.
if printf '%s\n' "$MANUAL_CHANGED" | grep -qE '^docs/manual/'; then
  echo "[pre-commit] 매뉴얼 변경 — pnpm manual:check 실행(장 원고·그림 낡음·도움말 id·절 링크)"
  [ -n "$PRECOMMIT_DRY_RUN" ] || without_git_env pnpm manual:check
fi

# 3) 비코드만? → skip (규칙은 pre-push 와 공유 — noncode.sh, WP-446)
. "$(dirname "$0")/noncode.sh"
NEEDS_REGRESSION=$(code_files "$CHANGED")
if [ -z "$NEEDS_REGRESSION" ]; then
  echo "[pre-commit] 비코드 변경만 감지 — E2E + gradle test skip"
  exit 0
fi

# 3.5) workplace-web 단위 테스트(vitest) — web 변경이 있으면 항상 실행 (WP-79).
# E2E 보다 먼저 돌려 순수 로직 회귀를 빠르게 실패시킨다. 브라우저가 필요 없는 검증은 E2E 대신 vitest 로 두므로,
# 이 단계가 빠지면 해당 회귀가 게이트를 통과한다.
# 페이지 테스트(renderPage — App 전체를 띄움)는 파일당 10초 안팎이라 120여 개가 전체를 40초에서 3분으로 늘렸다 —
# 커밋에서는 빼고(VITEST_SKIP_PAGE_TESTS, vitest.config.ts) pre-push 전체 회귀가 함께 돌린다 (WP-995).
# e2e 타입 검사 — e2e 목이 src/types 와 어긋나도 vitest·린트는 통과해 push 게이트에서야 드러났다(WP-1835).
# e2e 가 공용 스키마(wiki-editor-schema)의 타입을 소스 그대로 가져오므로 스키마만 바뀐 커밋도 함께 본다.
# 수 초짜리 tsc 라 락 없이 돌리고, vitest 보다 먼저 두어 타입 오류를 빠르게 실패시킨다.
E2E_TYPES_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^(apps/workplace-web/|packages/wiki-editor-schema/)' || true)
if [ -n "$E2E_TYPES_CHANGED" ]; then
  echo "[pre-commit] workplace-web 변경 — e2e 타입 검사(tsconfig.e2e.json)"
  [ -n "$PRECOMMIT_DRY_RUN" ] || (cd apps/workplace-web && pnpm typecheck:e2e)
fi
WEB_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^apps/workplace-web/' || true)
if [ -n "$WEB_CHANGED" ]; then
  echo "[pre-commit] workplace-web 변경 — vitest 단위 테스트 실행(페이지 테스트는 pre-push)"
  [ -n "$PRECOMMIT_DRY_RUN" ] || (cd apps/workplace-web && run_locked env VITEST_SKIP_PAGE_TESTS=1 pnpm test)
fi

# 3.6) 노트 동기화 서버(workplace-collab) — 서버·공용 스키마 변경 시 vitest 전체(실제 Hocuspocus 서버, 수십 초 이내) (WP-288).
# 공용 스키마(wiki-editor-schema)가 바뀌면 서버의 마크다운↔Yjs 코덱 결과가 달라지므로 함께 돌린다.
COLLAB_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^(apps/workplace-collab/|packages/wiki-editor-schema/)' || true)
if [ -n "$COLLAB_CHANGED" ]; then
  echo "[pre-commit] workplace-collab/스키마 변경 — collab vitest 실행"
  [ -n "$PRECOMMIT_DRY_RUN" ] || run_locked pnpm --filter @smart-workplace/workplace-collab test
fi

# 3.7) 게이트 훅 스크립트(scripts/husky/) — 셸 테스트(*.test.sh, 임시 저장소, 수십 초)를 돌린다 (WP-1208).
# 이 테스트는 CI 에서 돌지 않아, 여기서 돌리지 않으면 범위·기록 판정이 깨진 채 커밋된다(가짜 「검증 완료」가 남으면 회귀를 건너뛴다).
# 삭제도 센다 — CHANGED 는 삭제를 빼므로(--diff-filter=ACMR) 훅 파일만 따로 본다(지운 헬퍼를 source 하는 훅이 깨진 채 커밋되지 않게).
# 테스트는 임시 저장소에서 git 을 부르므로, 훅이 물려받은 git 환경을 끊고 돌린다(without_git_env).
if [ -n "$PRECOMMIT_CHANGED_FILES" ]; then
  HOOKS_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^scripts/husky/' || true)
else
  HOOKS_CHANGED=$(git diff --cached --name-only -- scripts/husky/)
fi
if [ -n "$HOOKS_CHANGED" ]; then
  echo "[pre-commit] 게이트 훅 변경 — 훅 셸 테스트 실행(pnpm test:hooks)"
  [ -n "$PRECOMMIT_DRY_RUN" ] || without_git_env pnpm test:hooks
fi

# 4) workplace-web 변경 영역 분석
# src/pages/ 서브디렉토리 = 도메인. 하드코딩하면 도메인 추가 시 드리프트되므로 동적으로 도출한다.
WEB_DOMAINS_RE=$(ls -d apps/workplace-web/src/pages/*/ 2>/dev/null | xargs -n1 basename | sort | tr '\n' '|' | sed 's/|$//')

# vitest 전용 파일(*.test.ts(x)·src/test/ 셋업·scripts 의 *.test.mjs)은 위 3.5 단계(페이지 테스트는 pre-push)가 검증하므로 E2E 선택에서 뺀다 (WP-968).
# 빼지 않으면 src/lib 의 테스트 파일 한 줄 변경도 그래프에서 화면을 못 찾아 ALL → 전체 E2E(35분)로 빠졌다.
UNIT_TEST_RE='^apps/workplace-web/(src/.*\.test\.(ts|tsx)|src/test/.*|scripts/.*\.test\.mjs)$'
E2E_CHANGED=$(printf '%s\n' "$CHANGED" | grep -vE "$UNIT_TEST_RE" || true)
UNIT_TEST_ONLY=$(printf '%s\n' "$CHANGED" | grep -E "$UNIT_TEST_RE" | head -1 || true)

# config/엔트리 변경은 그래프 분석 없이 무조건 전체 E2E (기존 동작 유지)
CONFIG_FORCE_FULL=$(printf '%s\n' "$E2E_CHANGED" | grep -E '^apps/workplace-web/(src/(main\.tsx|App\.tsx|index\.css|router\.tsx|vite-env\.d\.ts|setupTests\.ts)|(vite|playwright|eslint|postcss|tailwind)\.config\.(ts|js|cjs|mjs)|tsconfig.*\.json|package\.json|e2e/(factories|fixtures)/|scripts/)' 2>/dev/null | head -1 || true)

# components/api/lib/hooks/types 는 의존성 그래프로 영향 도메인만 역추적
SHARED_GRAPH_FILES=$(printf '%s\n' "$E2E_CHANGED" | grep -E '^apps/workplace-web/src/(components|api|lib|hooks|types)/.*\.(ts|tsx)$' || true)

GRAPH_DOMAINS=""
if [ -n "$SHARED_GRAPH_FILES" ] && [ -z "$PRECOMMIT_DRY_RUN" ]; then
  GRAPH_DOMAINS=$(cd apps/workplace-web && node scripts/affected-domains.mjs $SHARED_GRAPH_FILES)
elif [ -n "$SHARED_GRAPH_FILES" ]; then
  # dry-run 모드에서는 실제 그래프 계산 없이 표시만
  echo "[pre-commit][dry-run] 공유영역 변경 감지 — affected-domains.mjs 로 영향 도메인 계산 예정: $SHARED_GRAPH_FILES"
fi

WEB_PAGE_CHANGES=$(printf '%s\n' "$E2E_CHANGED" | grep -E '^apps/workplace-web/src/pages/' || true)
# 도메인 디렉토리 외 페이지(평탄 파일: LoginPage/SignupPage/HomePage 등) → 매핑 모호로 풀 E2E
NON_DOMAIN_PAGE=$(printf '%s\n' "$WEB_PAGE_CHANGES" | grep -vE "^apps/workplace-web/src/pages/($WEB_DOMAINS_RE)/" || true)

if [ -n "$CONFIG_FORCE_FULL" ] || [ -n "$NON_DOMAIN_PAGE" ] || [ "$GRAPH_DOMAINS" = "ALL" ]; then
  echo "[pre-commit] 공유 영역/매핑 외 변경 감지 — 전체 E2E 실행"
  # 전체 스위트는 빌드 비용보다 병렬화 이득이 커서 preview 서버로 실행 (playwright.config.ts 참조).
  # 도메인 한정 실행(아래)은 빌드(~1분)가 테스트 시간과 비슷해 dev 서버를 유지한다.
  [ -n "$PRECOMMIT_DRY_RUN" ] || (cd apps/workplace-web && run_locked env E2E_SERVER=preview pnpm test:e2e)
elif [ -n "$WEB_PAGE_CHANGES" ] || [ -n "$GRAPH_DOMAINS" ]; then
  # 5) 도메인 단독 변경 → 전역 smoke + 해당 도메인의 non-smoke (중복 0)
  PAGE_DOMAINS=$(printf '%s\n' "$WEB_PAGE_CHANGES" | sed -E 's|^apps/workplace-web/src/pages/([^/]+)/.*$|\1|' | sort -u)
  DOMAINS_STR=$(printf '%s\n%s\n' "$PAGE_DOMAINS" "$GRAPH_DOMAINS" | tr ' ' '\n' | sed '/^$/d' | sort -u | tr '\n' ' ')
  echo "[pre-commit] 도메인 한정 변경 감지: ${DOMAINS_STR}— 전역 smoke + 해당 도메인 non-smoke 실행"

  if [ -z "$PRECOMMIT_DRY_RUN" ]; then
    cd apps/workplace-web
    DOMAIN_RE=""
    for d in $DOMAINS_STR; do
      # 해당 도메인 spec 디렉토리가 있을 때만 추가 (현재는 e2e/pages 평탄)
      if [ -d "e2e/pages/$d" ]; then
        DOMAIN_RE="${DOMAIN_RE:+$DOMAIN_RE|}$d"
      fi
    done

    # 전역 smoke + 해당 도메인 spec 을 playwright 1회 호출로 실행 (WP-76).
    # grep 은 파일 경로가 포함된 전체 타이틀에 매칭되므로 "@smoke|pages/<도메인>/" 하나로 두 집합의
    # 합집합을 고른다(겹치는 도메인 smoke 도 1회만). 2회 호출 시 서버 기동·세션 락 대기가 두 번 든다.
    if [ -n "$DOMAIN_RE" ]; then
      run_locked pnpm test:e2e --grep "@smoke|pages/($DOMAIN_RE)/"
    else
      run_locked pnpm test:e2e --grep "@smoke"
    fi
    cd - >/dev/null
  fi
elif [ -n "$UNIT_TEST_ONLY" ] && [ -z "$(printf '%s\n' "$E2E_CHANGED" | grep -E '^apps/workplace-web/src/' || true)" ]; then
  # web 소스 쪽 변경이 vitest 전용 파일뿐 — 3.5 단계 vitest 로 충분 (WP-968)
  echo "[pre-commit] workplace-web 변경이 단위 테스트 파일뿐 — E2E skip (vitest 로 검증)"
else
  # 6) workplace-web 외 변경 (api 단독 등) — gradle 단계에서 회귀 검증
  echo "[pre-commit] workplace-web 변경 없음 — E2E skip (gradle 단계에서 회귀 검증)"
fi

# 7) Gradle — 변경분 기반 선택 실행 (타임아웃 회피). 풀 회귀는 pre-push 가 담당.
#    - 변경된 Java 에서 실행할 테스트 클래스를 도출:
#        · 테스트 파일 변경 → 그 클래스 자신(--tests "*Xxx")
#        · 메인 파일 변경   → 이름 규칙(Foo*Test/Foo*Tests/Foo*IT) 매칭 테스트를 파일시스템에서 검색
#    - 매칭 테스트 있음 → spotlessCheck + 해당 --tests 만 실행(빠른 피드백)
#    - Java/마이그/빌드 변경됐으나 매칭 테스트 없음 → spotlessCheck + compileTestJava 만(전체 test 는 pre-push 위임)
#    - api 변경 없음 → skip
#    spotlessCheck 로 Google Java Format 드리프트도 커밋 단계에서 차단(실패 시 `./gradlew :spotlessApply` 안내).

API_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^apps/workplace-api/' || true)
if [ -z "$API_CHANGED" ]; then
  echo "[pre-commit] workplace-api 변경 없음 — gradle skip"
  exit 0
fi

# 마이그레이션 변경 시 jOOQ 생성 코드 동반 갱신 강제.
# 스키마가 바뀌었는데 src/main/generated 를 재생성/커밋하지 않으면 타입 불일치가 런타임까지 샌다.
MIGRATION_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^apps/workplace-api/src/main/resources/db/migration/' || true)
if [ -n "$MIGRATION_CHANGED" ] && [ -z "$PRECOMMIT_DRY_RUN" ]; then
  echo "[pre-commit] 마이그레이션 변경 감지 — jOOQ 재생성(Docker 필요)"
  (cd apps/workplace-api && run_locked ./gradlew generateJooq --no-daemon)
  if ! git diff --quiet -- apps/workplace-api/src/main/generated; then
    echo "[pre-commit] ✗ 마이그레이션 변경으로 jOOQ 생성 코드가 갱신됨 — 함께 스테이지/커밋하세요:"
    echo "    git add apps/workplace-api/src/main/generated"
    exit 1
  fi
  echo "[pre-commit] jOOQ 생성 코드 최신 — 통과"
elif [ -n "$MIGRATION_CHANGED" ]; then
  echo "[pre-commit][dry-run] 마이그레이션 변경 — generateJooq + generated diff 검사 예정"
fi

JAVA_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^apps/workplace-api/src/(main|test)/java/.*\.java$' || true)

# 변경된 Java → 실행할 테스트 --tests 패턴 누적(중복 제거)
# ArchUnit 테스트(com.workplace.architecture)는 test 가 빼고 별도 JVM 의 archTest 만 돌린다(WP-2994) — test --tests 로
# 넘기면 0건으로 조용히 통과하므로 ARCH_ARGS 로 따로 모아 archTest --tests 로 돌린다.
TEST_ARGS=""
ARCH_ARGS=""
ARCH_DIR="apps/workplace-api/src/test/java/com/workplace/architecture/"
# add_test <패턴> <테스트 파일 경로> — 경로가 architecture 패키지면 archTest 쪽에 넣는다
# 중복 검사는 경로가 속한 목록 안에서만 — 같은 *Name 이 두 패키지에 있으면 양쪽 목록에 모두 들어가야 한다.
add_test() {
  case "$2" in
    "$ARCH_DIR"*)
      case "$ARCH_ARGS " in *" --tests \"$1\" "*) return 0 ;; esac   # 이미 있음
      ARCH_ARGS="$ARCH_ARGS --tests \"$1\"" ;;
    *)
      case "$TEST_ARGS " in *" --tests \"$1\" "*) return 0 ;; esac   # 이미 있음
      TEST_ARGS="$TEST_ARGS --tests \"$1\"" ;;
  esac
}

for f in $JAVA_CHANGED; do
  base=$(basename "$f" .java)
  case "$f" in
    apps/workplace-api/src/test/java/*)
      # 테스트 파일 변경 → 그 클래스 자신. 단 @Test 가 있는 구체 테스트일 때만(추상 베이스
      # /헬퍼는 0개 매칭 → vacuous green 위험이라 제외 → compile-only 로 떨어져 pre-push 위임). ArchUnit 은 @ArchTest 필드로 센다.
      if grep -qE '@Test|@ParameterizedTest|@RepeatedTest|@TestFactory|@ArchTest' "$f" 2>/dev/null; then
        add_test "*$base" "$f"
      fi
      ;;
    apps/workplace-api/src/main/java/*)
      # 메인 파일 변경 → 이름 규칙 매칭 테스트를 파일시스템에서 검색(없으면 추가 안 함 → No tests found 회피)
      while IFS= read -r tf; do
        [ -n "$tf" ] || continue
        add_test "*$(basename "$tf" .java)" "$tf"
      done <<EOF
$(find apps/workplace-api/src/test/java -type f \( -name "${base}*Test.java" -o -name "${base}*Tests.java" -o -name "${base}*IT.java" \) 2>/dev/null)
EOF
      ;;
  esac
done

cd apps/workplace-api
GRADLE_BASE="-x generateJooq --build-cache --configuration-cache"
if [ -n "$TEST_ARGS" ] || [ -n "$ARCH_ARGS" ]; then
  # test --tests 로 좁힌 실행에서는 build.gradle.kts 가 archTest 를 건너뛰므로, ArchUnit 변경분은 archTest --tests 로 따로 붙인다.
  TASKS=""
  [ -z "$TEST_ARGS" ] || TASKS="$TASKS test$TEST_ARGS"
  [ -z "$ARCH_ARGS" ] || TASKS="$TASKS archTest$ARCH_ARGS"
  CMD="./gradlew spotlessCheck$TASKS $GRADLE_BASE"
  echo "[pre-commit] 변경분 한정 gradle:$TASKS"
elif [ -n "$JAVA_CHANGED" ]; then
  CMD="./gradlew spotlessCheck compileTestJava $GRADLE_BASE"
  echo "[pre-commit] 매칭 테스트 없음(이름 규칙 밖) — compile/format 만, 전체 test 는 pre-push 위임"
else
  # Java 변경이 없으므로 spotlessCheck(자바 포맷)는 무의미 — compile 만(관련 없는 기존 드리프트로
  # 마이그/설정-only 커밋이 깨지지 않게). 전체 test 는 pre-push 위임.
  CMD="./gradlew compileTestJava $GRADLE_BASE"
  echo "[pre-commit] api 비-Java 변경(마이그/설정 등) — compile 만, 전체 test 는 pre-push 위임"
fi

if [ -n "$PRECOMMIT_DRY_RUN" ]; then
  echo "[pre-commit][dry-run] $CMD"
  exit 0
fi
eval "run_locked $CMD"
