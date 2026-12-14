#!/usr/bin/env node
// AI 현황 첫 진입 long task 측정 스크립트(WP-2808) — QA 15회차 측정 절차를 저장소에서 재현하는 로컬 개발용 도구.
//
//   node scripts/perf-ai-status.mjs [--url http://localhost:4173] [--repeats 4] [--cpu 4] [--delay 600] [--wait 2000] [--fixture <경로>]
//
// 준비: 운영 빌드(pnpm build) 산출물을 `vite preview` 로 띄워 둔 상태에서 실행한다. 픽스처는
// scripts/perf-fixtures/ai-status-overview.json — 실제 GET /admin/ai-status/overview 응답 형태에
// QA 표본과 같은 데이터(처리량 막대·백분위·종류별 표 행)를 채운 것. 무데이터 캡처본은 데이터 의존 구간
// 비용이 0 이라 기준선 대표성이 없어 이를 대체했다(원 캡처본은 git 히스토리 621761aa5 에 남아 있다).
//
// 재현하는 측정 조건(이슈 WP-2808 본문):
// 1. 운영 빌드 산출물을 **새 문서 로드**로 /settings/ai-status 에 연다(인증은 localStorage hasSession 표식 +
//    /auth·/users/me 목 응답 — 백엔드 없이 화면이 실제 경로로 부트하게 한다).
// 2. page.route('/api/**') 로 API 를 가로채, 개요 응답은 픽스처를 --delay(기본 600ms) 만큼 늦춰 재생한다 —
//    지연이 없으면 응답이 준비(차트 워밍)보다 먼저 와 단계 순서가 달라져 기준선이 흔들린다.
// 3. CDP Emulation.setCPUThrottlingRate 로 CPU 를 --cpu 배(기본 4×) 늦춘다.
// 4. 문서 시작부터 buffered PerformanceObserver('longtask') 로 메인 스레드 정지를 모은다.
// 5. (선택) 구간 귀속 — 저장소에는 performance.mark 가 없다. 원인 구간을 보고 싶으면 화면 코드에 임시로
//    performance.mark 를 넣고 돌린다(이름은 자유). 마크가 있으면 시각순으로 정렬해 이웃한 마크 사이를 한 구간으로 보고,
//    각 긴 태스크를 겹치는 시간이 가장 긴 구간("a → b")에 귀속한다. 마크가 하나라도 있으면 마지막 마크가
//    1초간 더 안 찍힐 때까지(최대 8초) 기다리고, 대표 태스크는 첫 마크 이후에 끝나는 가장 긴 태스크(앞의
//    설정 화면 공통 부팅 셸 제외)다. 마크가 없으면 전체 최장 태스크가 대표이고 구간은 "start → now" 한 칸이다.
//    원인 단언은 표본이 전부 「같은 한 구간」일 때만 긍정으로 찍고, 하나라도 다르면 불일치를 나열한다.
//
// 출력은 stdout(표본 행 + 합계 한 줄 + 원인 단언 한 줄), 진단(미모킹 요청·페이지 오류)은 stderr 다.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { chromium } from '@playwright/test'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_FIXTURE = path.join(__dirname, 'perf-fixtures', 'ai-status-overview.json')

const USAGE = '사용법: node perf-ai-status.mjs [--url <preview 주소>] [--repeats 4] [--cpu 4] [--delay 600] [--wait 2000] [--fixture <경로>]'

/** 인자 읽기 — node:util parseArgs(strict). 모르는 인자·잘못된 숫자는 종료 코드 2 로 끝낸다. */
function readArgs(argv) {
  let values
  try {
    ;({ values } = parseArgs({
      args: argv,
      options: {
        url: { type: 'string', default: 'http://localhost:4173' },
        repeats: { type: 'string', default: '4' },
        cpu: { type: 'string', default: '4' },
        delay: { type: 'string', default: '600' },
        wait: { type: 'string', default: '2000' },
        fixture: { type: 'string', default: DEFAULT_FIXTURE },
        help: { type: 'boolean', short: 'h', default: false },
      },
      strict: true,
    }))
  } catch (error) {
    console.error(`${error.message} (사용법: --help)`)
    process.exit(2)
  }
  if (values.help) {
    console.log(USAGE)
    process.exit(0)
  }
  const opts = {
    url: values.url,
    fixture: values.fixture,
    repeats: Number(values.repeats),
    cpu: Number(values.cpu),
    delay: Number(values.delay),
    wait: Number(values.wait),
  }
  // 최소값 — repeats·cpu 는 1 이상, delay·wait 는 0 이상(모두 유한 숫자)
  const minimums = { repeats: 1, cpu: 1, delay: 0, wait: 0 }
  for (const [key, min] of Object.entries(minimums)) {
    if (!Number.isFinite(opts[key]) || opts[key] < min) {
      console.error(`--${key} 는 ${min} 이상 숫자여야 한다: ${values[key]}`)
      process.exit(2)
    }
  }
  return opts
}

/**
 * /api/** 를 가로채는 핸들러 — 개요는 픽스처를 --delay 만큼 늦춰 재생하고, 나머지는 화면 부트에 필요한 최소 목
 * 응답으로 받는다. 미모킹 경로는 404 로 바로 실패시켜(4xx 는 재시도 없음 — lib/queryRetry) 렌더가 깨지지 않게
 * 하고 stderr 에 모아 나중에 목록을 채운다.
 */
async function installApiRoutes(page, { delay, fixtureBody, unknownPaths }) {
  // 인증·공통 부가 조회 — QA 측정 때 실제 서버가 준 것과 같은 빈 성공 값(모양은 src/test/msw/baseHandlers 참조)
  const token = JSON.stringify({ accessToken: 'perf-mock-token', tokenType: 'Bearer', expiresIn: 3600 })
  const adminMe = JSON.stringify({
    id: 1,
    username: 'admin',
    email: 'admin@example.com',
    name: '측정 관리자',
    isActive: true,
    createdAt: '2026-01-01T00:00:00Z',
    kind: 'HUMAN',
    aiAvailable: false,
    hasPassword: true,
    avatarUrl: null,
    roles: [{ id: 1, name: 'ADMIN', description: '시스템 관리자', isSystem: true }],
  })
  const fixed = new Map([
    ['POST /api/v1/auth/refresh', token],
    ['POST /api/v1/auth/login', token],
    ['GET /api/v1/auth/memberships', JSON.stringify([{ tenantId: 1, tenantName: '측정 워크스페이스', tenantSlug: 'measure' }])],
    ['GET /api/v1/users/me', adminMe],
    ['GET /api/v1/users/me/display-preferences', JSON.stringify({ bodyFontSize: 'MEDIUM' })],
    ['GET /api/v1/notifications/unread-count', JSON.stringify({ count: 0 })],
    ['GET /api/v1/messaging/threads/inbox/unread-count', JSON.stringify({ count: 0 })],
    ['GET /api/v1/users/avatars', '[]'],
    ['GET /api/v1/app-links/config', JSON.stringify({ appHost: null })],
    // 측정 때 실제 서버가 준 응답 그대로(live 스택 캡처) — 미모킹 404 가 화면 오류·재렌더를 만들면 측정이 어긋난다
    ['GET /api/v1/mail/settings', JSON.stringify({ composeMode: 'DOCK' })],
    ['GET /api/v1/mail/unread-summary', JSON.stringify({ workUnread: 0 })],
    ['GET /api/v1/messaging/channels', '[]'],
    ['GET /api/v1/messaging/dms', '[]'],
    ['GET /api/v1/ai/chat/active', JSON.stringify({ limit: 3, items: [] })],
    // 통합 SSE — 본문을 바로 닫으면 브라우저가 기본(3초 뒤) 재연결이라 측정 창(2초) 안에 새 요청이 없다
    ['GET /api/v1/events', ''],
  ])
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const key = `${req.method()} ${url.pathname}`
    // 개요 응답 — 픽스처 재생(+응답 지연). QA 표본과 같은 「준비가 데이터보다 먼저」 순서를 만든다.
    if (key === 'GET /api/v1/admin/ai-status/overview') {
      await new Promise((resolve) => setTimeout(resolve, delay))
      await route.fulfill({ status: 200, contentType: 'application/json', body: fixtureBody })
      return
    }
    if (key === 'GET /api/v1/events') {
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' })
      return
    }
    const body = fixed.get(key)
    if (body !== undefined) {
      await route.fulfill({ status: 200, contentType: 'application/json', body })
      return
    }
    if (!unknownPaths.has(key)) {
      unknownPaths.add(key)
      console.error(`[미모킹] ${key} → 404 (화면 오류가 나면 이 목록에 목 응답을 추가할 것)`)
    }
    await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ message: 'perf-ai-status 미모킹' }) })
  })
}

/**
 * 문서 안에서 수집 — performance.mark 를 시각순으로 정렬해 구간 경계(0 ~ 마크들 ~ 지금)를 만들고,
 * buffered longtask 가 모은 긴 태스크마다 겹치는 시간이 가장 긴 구간을 붙여 돌려준다.
 * 태스크가 마크를 사이에 두고 이어질 수 있어(시작 구간만 보면 원인을 오해한다) 시작 시각이 아니라 겹침으로 귀속한다.
 */
function collectInPage() {
  const marks = performance
    .getEntriesByType('mark')
    .map((e) => ({ name: e.name, t: e.startTime }))
    .sort((a, b) => a.t - b.t)
  const bounds = [{ name: 'start', t: 0 }, ...marks, { name: 'now', t: performance.now() }]
  const intervals = []
  for (let i = 0; i + 1 < bounds.length; i++) {
    intervals.push({ name: `${bounds[i].name} → ${bounds[i + 1].name}`, start: bounds[i].t, end: bounds[i + 1].t })
  }
  const longTasks = (window.__wp2808LongTasks ?? []).map((task) => {
    let interval = null
    let best = 0
    for (const m of intervals) {
      const overlap = Math.min(task.startTime + task.duration, m.end) - Math.max(task.startTime, m.start)
      if (overlap > best) {
        best = overlap
        interval = m.name
      }
    }
    return { startTime: task.startTime, duration: task.duration, interval }
  })
  // 진단 — QA 표(FCP·부팅 구간)와 비교하기 위한 페이지 부트 시각
  const nav = performance.getEntriesByType('navigation')[0]
  const fcp = performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint')
  return {
    marks,
    longTasks,
    fcp: fcp ? fcp.startTime : null,
    nav: nav ? { domContentLoaded: nav.domContentLoadedEventEnd, loadEnd: nav.loadEventEnd } : null,
  }
}

/** 표 한 행 정수 반올림 — 시작·길이(ms)를 소수점 없이 맞춘다. */
function fmt(n) {
  return n === null || n === undefined ? '—' : String(Math.round(n))
}

/**
 * 대표 태스크 — 마크가 있으면 첫 마크 이후에 끝나는 태스크 중 가장 긴 것(첫 마크 앞의 설정 화면 공통 부팅 셸은
 * 어떤 설정 화면에서나 나타나 이 페이지 원인이 아니므로 제외). 후보가 없거나 마크가 없으면 전체 최장 태스크.
 */
function pickRepresentative({ marks, longTasks }) {
  const firstMark = marks[0]
  const candidates = firstMark ? longTasks.filter((t) => t.startTime + t.duration >= firstMark.t) : longTasks
  const pool = candidates.length > 0 ? candidates : longTasks
  return pool.reduce((best, task) => (best === null || task.duration > best.duration ? task : best), null)
}

async function main() {
  const opts = readArgs(process.argv.slice(2))
  const fixtureBody = readFileSync(opts.fixture, 'utf8')
  // 픽스처가 진짜 응답 형태인지 먼저 확인한다 — 깨진 픽스처로 재생하면 화면이 오류로 가 절대 재현이 안 된다.
  JSON.parse(fixtureBody)

  console.error(`측정 시작 — url=${opts.url} repeats=${opts.repeats} cpu=${opts.cpu}× delay=${opts.delay}ms wait=${opts.wait}ms`)
  console.error(`픽스처 ${path.relative(process.cwd(), opts.fixture)} (${fixtureBody.length} bytes)`)

  const browser = await chromium.launch()
  // QA 조건과 같은 1440×900 — 한 컨텍스트에서 표본을 이어 새 문서 로드한다(브라우저 캐시·SW 를 QA 와 같은 상태로).
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addInitScript(() => {
    // 새 문서가 로그인 상태로 부트하게 하는 세션 표식(src/lib/auth/sessionFlag.ts AUTH_FLAG_KEY)
    window.localStorage.setItem('hasSession', '1')
    // buffered longtask — 관찰자를 문서 시작부터 달아 첫 태스크도 놓치지 않는다
    window.__wp2808LongTasks = []
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__wp2808LongTasks.push({ startTime: entry.startTime, duration: entry.duration })
      }
    })
    observer.observe({ type: 'longtask', buffered: true })
  })

  const unknownPaths = new Set()
  // 표본별 {index, representative, interval} — 표·합계·원인 단언이 모두 여기서 나온다
  const samples = []
  for (let i = 1; i <= opts.repeats; i++) {
    const page = await context.newPage()
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    const cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: opts.cpu })
    await installApiRoutes(page, { delay: opts.delay, fixtureBody, unknownPaths })
    await page.goto(new URL('/settings/ai-status', opts.url).toString(), { waitUntil: 'load' })
    // 최소 opts.wait 는 기다린 뒤, 마크가 있으면 새 마크가 1초간 안 찍힐 때까지(최대 8초) 더 기다린다.
    // 마크가 없으면 바로 통과한다.
    await page.waitForTimeout(opts.wait)
    await page.waitForFunction(
      () => {
        const marks = performance.getEntriesByType('mark')
        if (marks.length === 0) return true
        return performance.now() - Math.max(...marks.map((m) => m.startTime)) >= 1000
      },
      undefined,
      { timeout: 8000, polling: 250 },
    ).catch(() => {}) // 8초 상한 — 넘으면 지금까지 모인 것으로 수집한다
    const collected = await page.evaluate(collectInPage)
    await page.close()

    const representative = pickRepresentative(collected)
    samples.push({ index: i, representative, interval: representative ? (representative.interval ?? '(구간 없음)') : null })
    console.error(
      `[표본 ${i}] FCP ${fmt(collected.fcp)}ms · DCL ${fmt(collected.nav?.domContentLoaded)}ms · load ${fmt(collected.nav?.loadEnd)}ms · 긴 태스크 ${collected.longTasks.length}개 · 마크 ${collected.marks.length}개`,
    )
    const taskList = collected.longTasks.map((t) => `${Math.round(t.duration)}@${Math.round(t.startTime)}[${t.interval ?? '?'}]`).join(' ')
    console.error(`[표본 ${i}] 긴 태스크 목록: ${taskList || '(없음)'}`)
    for (const error of pageErrors) console.error(`[표본 ${i}] pageerror: ${error}`)
  }
  await browser.close()

  // ─── 표(표본 행 + 합계 한 줄) — stdout ───
  console.log(`${'표본'.padEnd(6)}${'시작(ms)'.padStart(10)}${'길이(ms)'.padStart(10)}  구간`)
  console.log('-'.repeat(72))
  for (const s of samples) {
    const task = s.representative
    console.log(`${String(s.index).padEnd(6)}${fmt(task?.startTime).padStart(10)}${fmt(task?.duration).padStart(10)}  ${s.interval ?? '없음'}`)
  }
  const durations = samples.flatMap((s) => (s.representative ? [s.representative.duration] : []))
  const min = durations.length ? Math.round(Math.min(...durations)) : null
  const max = durations.length ? Math.round(Math.max(...durations)) : null
  const over300 = durations.filter((d) => d >= 300).length
  console.log(`합계: ${samples.length}표본 · 긴 태스크 길이 min ${fmt(min)}ms / max ${fmt(max)}ms · ${durations.length ? `≥300ms ${over300}/${durations.length}` : '긴 태스크 없음(≥300ms 0/0)'}`)

  // ─── 원인 단언 한 줄 — 표본이 전부 「같은 한 구간」일 때만 긍정 단언 ───
  const missing = samples.filter((s) => !s.representative).map((s) => `표본 ${s.index}`)
  if (samples.length === 0 || missing.length > 0) {
    console.log(`원인 구간: 단언 불가 — 대표 긴 태스크가 없는 표본: ${missing.join(', ') || '없음(긴 태스크 0건)'} — 측정 조건(지연·CPU·픽스처)을 확인할 것`)
  } else if (samples.every((s) => s.interval === samples[0].interval)) {
    console.log(`원인 구간: ${samples[0].interval} — 표본 ${samples.length}/${samples.length} 동일`)
  } else {
    console.log(`원인 구간: 단언 불가 — 표본 간 구간 불일치 [${samples.map((s) => `표본${s.index} ${s.interval}`).join(' · ')}]`)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
