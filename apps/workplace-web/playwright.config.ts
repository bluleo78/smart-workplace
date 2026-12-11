import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { defineConfig, devices } from '@playwright/test'

const CI = !!process.env.CI

// E2E 전용 포트.
// - CI: 단일 러너이므로 고정 6173.
// - 로컬: 병렬 Claude 세션이 각자 E2E/pre-commit 을 돌려도 같은 dev 서버를 물지 않도록
//   런마다 고유 포트로 격리한다(20000~29999, 앱 포트 6060/6070/6080/6090/6173/6174 회피).
//   ⚠️ config 는 main + 각 worker 프로세스에서 따로 평가되므로 process.pid 기반은 worker 마다
//   값이 달라져 baseURL≠서버포트(CONNECTION_REFUSED)가 된다. 그래서 main 에서 한 번만 정해
//   process.env.E2E_PORT 에 심고, 스폰되는 worker 가 이를 상속하게 한다. E2E_PORT 외부 오버라이드 허용.
if (!CI && !process.env.E2E_PORT) {
  process.env.E2E_PORT = String(20000 + Math.floor(Math.random() * 10000))
}
const PORT = Number(process.env.E2E_PORT ?? 6173)
const HOST = `http://localhost:${PORT}`

// 노트 동시 편집 동기화 서버(workplace-collab, 테스트 모드) 포트 — E2E_PORT 와 같은 이유로 main 에서 한 번 정해
// worker 가 상속한다(e2e/fixtures/collab.ts 가 이 값으로 /__test/* 를 부른다). 로컬은 30000~39999 로 웹 포트 대역과 겹치지 않게.
if (!process.env.E2E_COLLAB_PORT) {
  process.env.E2E_COLLAB_PORT = String(CI ? 6195 : 30000 + Math.floor(Math.random() * 10000))
}
const COLLAB_PORT = Number(process.env.E2E_COLLAB_PORT)
// 테스트 모드 내부 토큰 — 셸·.env.local 의 INTERNAL_SERVICE_TOKEN/WORKPLACE_AI_AGENT_TOKEN 이 새어 들어와
// e2e/fixtures/collab.ts 의 revalidate 호출이 401 이 되지 않도록 명시 주입한다. 포트와 같이 env 로 worker 에 물려
// fixture 가 같은 값을 읽는다(literal 은 여기 한 곳).
process.env.E2E_COLLAB_INTERNAL_TOKEN ??= 'collab-test-internal'
const COLLAB_INTERNAL_TOKEN = process.env.E2E_COLLAB_INTERNAL_TOKEN

// E2E 서버 모드(E2E_SERVER=preview 로 선택, 기본 dev).
// - dev: Vite dev 서버. 요청마다 온디맨드 트랜스폼이라 워커를 늘려도 단일 서버가 병목이 된다.
//   기동이 즉시라 소수 spec 을 돌리는 pre-commit·로컬 디버그(ui/headed)에 적합.
// - preview: 한 번 번들한 결과물을 vite preview 로 정적 서빙. 빌드(~1분) 비용 대신 트랜스폼 병목이
//   사라져, 전체 스위트를 도는 pre-push 에서 워커를 더 올릴 수 있다.
//   ⚠️ webServer 는 globalSetup(세션 락)보다 먼저 기동되므로 빌드는 락 보호를 못 받는다.
//   병렬 세션이 dist/ 를 서로 덮어쓰지 않도록 포트별 임시 디렉토리로 빌드한다(teardown 에서 정리 —
//   e2e/global-lock.ts).
const PREVIEW = process.env.E2E_SERVER === 'preview'
const PREVIEW_OUT_DIR = join(tmpdir(), `smart-workplace-e2e-dist-${PORT}`)
process.env.E2E_PREVIEW_OUT_DIR = PREVIEW ? PREVIEW_OUT_DIR : ''

// Playwright E2E 설정.
// - Vite dev 서버를 자동 기동(위 PORT)하고 Chromium 에서 실행
// - 백엔드 호출은 page.route() 로 모킹 — workplace-api 미기동 상태에서도 실행 가능
// - 산출물: ../../test-results/e2e
export default defineConfig({
  testDir: './e2e',
  outputDir: '../../test-results/e2e',
  // 병렬 세션 간 실행 직렬화(워커 오버서브스크립션 방지) — e2e/global-lock.ts 참조.
  globalSetup: './e2e/global-lock.ts',

  fullyParallel: true,
  forbidOnly: CI,
  // 로컬 1회 재시도 = 게이트 안전망. 근본 원인은 위/아래 fix 로 잡되, 남은 롱테일 플래키(예:
  // report 의 8도메인 산발 1/100)가 커밋을 막지 않게 한다. 재시도 통과도 'flaky' 로 보고되어
  // 은폐가 아니라 가시화된다(원인 수정을 대체하지 않고 게이트에만 얹는 그물).
  retries: CI ? 2 : 1,
  // 단일 Vite 서버가 병목이라 워커를 더 늘려도 throughput 은 안 오르고 큐 지연만 커진다
  // (8워커 유효 병렬도 5.3x). 동시성을 낮춰 지연 스파이크 → 플래키를 줄인다.
  // 코어 비율('50%')은 머신마다 워커 수가 달라지고 워커마다 Chromium 여러 개가 붙어 8코어에서도
  // 시스템이 포화됐다 — 로컬은 3 으로 고정한다 (WP-98). preview 모드도 같은 워커 수를 쓴다.
  workers: CI ? 1 : 3,
  reporter: 'html',

  // 단언 기본 타임아웃 5초는 서버 부하 시 lazy 라우트 트랜스폼 지연(간헐 5~8초)에 걸려
  // 비결정적 실패를 낸다. 10초로 올려 통과 경로 속도엔 영향 없이 지연 스파이크를 흡수한다.
  // toPass 는 기본값이 테스트 타임아웃(30초)이라 회귀 시 한 시도에 30초씩 돈다 — 단언 타임아웃과 맞춘다(WP-225).
  expect: { timeout: 10_000, toPass: { timeout: 10_000 } },

  use: {
    baseURL: HOST,
    // 액션(클릭 등)도 부하 시 지연/일시적 오버레이를 넘기도록 재시도 창을 넓힌다.
    actionTimeout: 15_000,
    // retain-on-failure 는 모든 테스트를 녹화해 워커 수명 동안 .playwright-artifacts-<n>/traces 에
    // 리소스를 쌓는다(풀테스트 green 워크트리 4.9G, WP-2702). 그래서 첫 재시도 때만 녹화한다.
    // 로컬 retries 1·CI 2 라 실패·흔들림 테스트는 첫 재시도의 trace 가 남는다 — 첫 시도 자체는 녹화하지 않으므로
    // 흔들림이 재시도에서 통과하면 통과한 재시도의 trace 만 남는다(예전 주석의 「retries 0 이면 trace 없음」 이유는 더는 해당하지 않는다).
    trace: 'on-first-retry',
    // 기본은 SW 차단 — mock(page.route) 이 SW 에 가로채이지 않게. PWA 스펙만 allow.
    serviceWorkers: 'block',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      // 모바일 셸 스펙은 mobile 프로젝트에서만 실행(데스크톱 뷰포트에선 셸이 렌더되지 않음).
      testIgnore: /pages\/mobile\//,
    },
    {
      // 모바일 셸(WP-121) — iPhone 13 뷰포트·터치. 브라우저는 chromium 고정(웹킷 설치 불요).
      name: 'mobile',
      use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' },
      testMatch: /pages\/mobile\/.*\.spec\.ts/,
    },
  ],

  webServer: [
    {
      // 노트 동시 편집(WP-171) — API 없이 메모리 저장·인증 스텁으로 도는 테스트 모드 동기화 서버.
      // 노트 에디터는 첫 동기화 전까지 본문 대신 skeleton 을 보이므로, 에디터를 여는 모든 spec 이 이 서버를 필요로 한다.
      // 문서는 테스트마다 네임스페이스로 격리된다(auth.fixture 의 collabNs) — 병렬 worker 가 한 서버를 같이 써도 섞이지 않는다.
      command: 'pnpm --filter @smart-workplace/workplace-collab start:test',
      env: { PORT: String(COLLAB_PORT), COLLAB_TEST_MODE: '1', INTERNAL_SERVICE_TOKEN: COLLAB_INTERNAL_TOKEN },
      url: `http://localhost:${COLLAB_PORT}/__test/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // --port/--strictPort 로 PORT 강제. 포트가 점유돼 있으면(드문 랜덤 충돌) 조용히 다른 포트로
      // 새지 않고 즉시 실패하도록 strictPort 를 둔다.
      // preview 모드는 tsc 없이 vite build 만 수행(타입 검사는 typecheck 게이트 담당) 후 같은 outDir 을 서빙.
      // preview 서버는 server.proxy 를 상속하므로 모킹 누락 /api 는 dev 와 동일하게 즉시 503 이 된다.
      command: PREVIEW
        ? `pnpm exec vite build --outDir ${PREVIEW_OUT_DIR} --emptyOutDir --logLevel warn && pnpm exec vite preview --outDir ${PREVIEW_OUT_DIR} --port ${PORT} --strictPort`
        : `pnpm dev --port ${PORT} --strictPort`,
      // E2E 는 백엔드 없이 page.route() 모킹으로 동작 → 프록시 콜드스타트 대기를 끄도록 신호를 내린다.
      // E2E_COLLAB_PORT — vite 의 /collab 웹소켓 프록시가 위 동기화 서버로 가게 한다(vite.config.ts COLLAB_TARGET).
      // APP_VERSION·GIT_SHA — 「새 소식」(WP-439) 이 실행 중 버전으로 노트를 고르므로 픽스처 노트와 맞는 값을 고정한다.
      // E2E_RELEASE_NOTES_DIR — 노트 별칭을 픽스처 폴더로 돌린다(vite.config.ts RELEASE_NOTES_DIR).
      env: {
        E2E: '1',
        E2E_COLLAB_PORT: String(COLLAB_PORT),
        APP_VERSION: '0.9.0',
        GIT_SHA: 'a5d66d0e1234',
        E2E_RELEASE_NOTES_DIR: fileURLToPath(new URL('./e2e/fixtures/releases', import.meta.url)),
      },
      url: HOST,
      // 병렬 세션 격리를 위해 로컬에서도 기존 서버 재사용 금지(매 런 자체 서버 기동).
      reuseExistingServer: false,
      // preview 는 빌드 시간(부하 시 1분+)까지 포함해 기다려야 한다.
      timeout: PREVIEW ? 300_000 : 120_000,
    },
  ],
})
