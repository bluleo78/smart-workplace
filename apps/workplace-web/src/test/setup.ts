// 컴포넌트 테스트(dom 프로젝트, *.test.tsx) 공통 셋업 — vitest.config.ts 의 dom 프로젝트만 불러온다.
// jest-dom 매처(toBeInTheDocument 등)를 expect 에 붙이고, jsdom 에 없는 브라우저 API 를 최소한으로 보강한다.
// 렌더 트리 정리(cleanup)는 RTL 이 전역 afterEach(vitest globals: true)에 스스로 건다.
import '@testing-library/jest-dom/vitest'

import { cleanup, configure, getConfig } from '@testing-library/react'
import * as React from 'react'
import { toast } from 'sonner'
import { afterAll, afterEach, beforeEach } from 'vitest'

import { runTestResets } from '@/lib/testResets'

import { settleHistory } from './history'
import { memoryStorage } from './memoryStorage'
import { server, unhandledRequests } from './msw/server'
import { describePendingRequests, settleDelayMs, waitForPendingRequests } from './pendingRequests'

// React 19 개발 빌드는 JSX 요소를 만들 때마다 owner stack 용으로 Error 를 만들어 호출 스택을 잡는다(1초에 1만 개까지, 렌더마다 초기화).
// 화면 테스트에서는 이것이 CPU 의 1할 남짓을 먹었다(issueListColumns 프로파일: jsx·jsxDEV 자체 시간 7.8초/65초, WP-1002).
// owner stack 은 React 경고 메시지의 컴포넌트 스택에만 쓰여 테스트 판정과 무관하므로, 계수기를 상한에 묶어 늘 생략하게 한다.
const reactInternals = (React as unknown as Record<string, Record<string, unknown> | undefined>)
  .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
if (reactInternals && 'recentlyCreatedOwnerStacks' in reactInternals) {
  Object.defineProperty(reactInternals, 'recentlyCreatedOwnerStacks', { get: () => Number.MAX_SAFE_INTEGER, set: () => {}, configurable: true })
}

// ResizeObserver — Radix Popper(Popover·DropdownMenu)·cmdk 가 마운트 시 생성한다. 크기 측정은 테스트 관심사가 아니라 빈 구현.
if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

// scrollIntoView — cmdk 가 선택 항목을 보이게 하려 호출한다. jsdom 은 레이아웃이 없어 미구현.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
// Element.scrollTo — 모바일 탭바·보드·일정이 탭을 다시 누르면 맨 위로 올린다. 스크롤 위치는 레이아웃이라 관심사가 아니다(E2E @layout).
if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {}

// 포인터 캡처 — Radix Select·크기 조절 손잡이·AI 시트 끌기가 pointerdown 에 부른다. jsdom 미구현이라 없으면 열리다 던진다.
// 테스트 파일마다 따로 넣던 보강을 여기로 모았다(WP-995).
Element.prototype.hasPointerCapture ??= () => false
Element.prototype.setPointerCapture ??= () => {}
Element.prototype.releasePointerCapture ??= () => {}

// Blob.stream — 올린 파일의 내용을 읽는다. jsdom 의 File 에는 없어, Node 24.13(undici 7.18)에서는 FormData 가 다시 감싼
// 파일의 multipart 본문 읽기가 끝나지 않고 파일 올리기 응답이 화면까지 오지 않는다(WP-3305). 빈 구현이 아니라 실제 바이트를 내보낸다.
Blob.prototype.stream ??= function (this: Blob) {
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    start: async (controller) => {
      const bytes = new Uint8Array(await this.arrayBuffer())
      // 빈 파일은 조각 없이 끝낸다 — 빈 조각을 내보내면 Node 24.13 의 multipart 본문 읽기가 다시 멈춘다.
      if (bytes.byteLength > 0) controller.enqueue(bytes)
      controller.close()
    },
  })
}

// objectURL — 인증 이미지·첨부 미리보기·다운로드가 blob 을 objectURL 로 바꾼다. jsdom 엔 없어 가짜 URL 을 준다(픽셀 렌더는 관심사가 아니다).
// 값을 단언하는 테스트는 vi.spyOn(URL, 'createObjectURL') 로 바꾼다 — 여기서 메서드가 생겨 spyOn 이 가능해진다.
// 캔버스(getContext)는 보강하지 않는다 — useThemeColor·imageDownscale 이 null 컨텍스트를 「캔버스 없음」으로 다루므로,
// 전역으로 넣으면 그 분기가 바뀐다. 간트처럼 캔버스가 필요한 화면은 test/kits/projects/timeline.ts 의 stubCanvas 를 쓴다.
URL.createObjectURL ??= () => 'blob:fake'
URL.revokeObjectURL ??= () => {}

// matchMedia — useIsMobile·테마·플랫폼 판정이 부른다. jsdom 은 미구현이라 늘 「맞지 않음」(데스크톱 폭)으로 둔다.
// 모바일 화면을 보는 테스트는 vi.spyOn(window, 'matchMedia') 로 바꾼다.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList
}

// IntersectionObserver — 무한 스크롤·지연 표시가 생성한다. 교차 여부는 레이아웃이라 페이지 테스트의 관심사가 아니다(E2E @layout).
if (!globalThis.IntersectionObserver) {
  globalThis.IntersectionObserver = class {
    readonly root = null
    readonly rootMargin = ''
    readonly thresholds = []
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  } as unknown as typeof IntersectionObserver
}

// localStorage·sessionStorage — Node 25+ 의 실험적 전역 Web Storage 가 jsdom 것을 가리고, --localstorage-file 없이는
// 메서드가 없는 빈 객체라 clear()·getItem() 이 터진다. 실행하는 Node 버전과 무관하게 같은 결과가 나오도록 인메모리로 세운다.
for (const name of ['localStorage', 'sessionStorage'] as const) {
  if (typeof globalThis[name]?.clear !== 'function') {
    Object.defineProperty(globalThis, name, { value: memoryStorage(), configurable: true, writable: true })
  }
}

// MSW(WP-971) — 페이지 테스트가 API 를 네트워크 계층에서 모킹한다. 처리하지 못한 요청은 모아 두었다가
// 테스트 끝에 실패시킨다(E2E 의 「모킹 누락은 503」과 같은 원칙 — 누락이 조용히 지나가면 빈 화면을 정상으로 착각한다).
server.listen({
  onUnhandledRequest(request) {
    unhandledRequests.push(`${request.method} ${new URL(request.url).pathname}`)
  },
})
// 진행 중인 MSW 요청(WP-1967) — 파일 끝에서 늦게 응답하는 핸들러(delay 등)가 DOM 환경이 내려간 뒤 응답하면
// ProgressEvent 미정의로 처리 안 된 오류가 난다. 시작·종료를 추적해 afterAll 에서 비기를 기다린다.
// 값은 「METHOD URL」 — 상한을 넘겨 남은 요청을 경고에 적어 다음 실패의 원인을 찾게 한다.
const pendingRequests = new Map<string, string>()
server.events.on('request:start', ({ request, requestId }) => pendingRequests.set(requestId, `${request.method} ${request.url}`))
// 테스트가 가짜 타이머를 켠 채 끝나도 아래 정리가 멈추지 않게 진짜 setTimeout·시계를 잡아 둔다.
const realSetTimeout = globalThis.setTimeout
const realNow = Date.now.bind(Date)
// 마지막 요청이 끝난 시각 — 끝난 직후의 응답 이벤트 전달이 afterAll 의 서버 닫기와 겹치지 않게 본다.
let lastRequestEndedAt = 0
// 요청이 끝난 것으로 본다 — 진행 중에서 빼고 끝난 시각을 적는다(afterAll 이 그 뒤 응답 이벤트 전달을 기다린다).
const settleRequest = ({ requestId }: { requestId: string }) => {
  pendingRequests.delete(requestId)
  lastRequestEndedAt = realNow()
}
server.events.on('request:end', settleRequest)
// 핸들러가 던지면 request:end 가 나오지 않지만, 인터셉터가 XHR 에 기본 500 응답을 보내 응답 이벤트는 그대로 온다 —
// 그래서 정상 종료와 똑같이 끝난 시각을 적어 그 전달도 기다리게 한다(WP-1967 리뷰 후속 반려).
server.events.on('unhandledException', settleRequest)
// renderPage 가 늘린 비동기 대기(WP-1006)를 테스트마다 RTL 기본값으로 되돌린다 — 같은 워커의 다음 컴포넌트 테스트에 새지 않게.
const DEFAULT_ASYNC_TIMEOUT = getConfig().asyncUtilTimeout
// 닫히는 중인 알림(sonner)을 마지막으로 본 시각(WP-1259) — sonner 는 알림을 닫을 때 200ms 뒤 목록에서 빼는 타이머를 걸고,
// 화면이 내려가도 그 타이머를 지우지 않는다. 파일 끝 무렵 그 타이머가 남으면 DOM 환경이 내려간 뒤 터져
// 「window is not defined」 처리 안 된 오류로 게이트를 깼다. 앞 테스트가 남긴 타이머가 짧은 마지막 테스트 뒤에 터질 수도 있어,
// 테스트마다 끝날 때 닫히는 알림이 있으면 시각을 적고 파일 끝(afterAll)에서 그 타이머가 끝날 만큼만 기다린다.
let toastClosingSeenAt = 0
/** sonner 가 닫히는 알림을 목록에서 빼기까지 걸리는 시간(TIME_BEFORE_UNMOUNT 200ms)보다 조금 길게. */
const TOAST_REMOVE_WAIT_MS = 250
afterEach(async () => {
  configure({ asyncUtilTimeout: DEFAULT_ASYNC_TIMEOUT })
  if (document.querySelector('[data-sonner-toast][data-removed="true"]')) toastClosingSeenAt = realNow()
  // 화면을 핸들러 초기화보다 먼저 내린다 — RTL 의 자동 cleanup 은 이 afterEach 뒤에 돌아, 그 사이 아직 떠 있는 화면이 보낸
  // 조회(SSE·대화·공간 목록)와 내려가며 보내는 요청(임시저장·취소)이 이미 비운 핸들러에 걸려, 부하가 큰 전체 실행에서
  // 다음 테스트를 「핸들러 없는 요청」으로 실패시켰다(WP-1002). 내린 뒤 한 틱 기다려 그 요청이 이 테스트의 핸들러로 처리되게 한다.
  cleanup()
  // 화면이 내려가며 놓은 동기화 세션을 유예(5초) 없이 바로 정리한다 — 남은 타이머가 DOM 환경을 내린 뒤 돌아 게이트를 깼다(WP-1206).
  runTestResets()
  await new Promise((resolve) => realSetTimeout(resolve, 0))
  server.resetHandlers()
  window.localStorage.clear()
  const missed = unhandledRequests.splice(0)
  if (missed.length) throw new Error(`MSW 핸들러가 없는 요청: ${[...new Set(missed)].join(', ')}`)
})
// 앞 테스트가 끝난 뒤에야 도착한 요청은 어느 테스트 것인지 가릴 수 없어, 다음 테스트의 실패로 돌리지 않고 버린다.
beforeEach(() => {
  unhandledRequests.length = 0
})
afterAll(async () => {
  // 서버를 닫기 전에 진행 중인 요청이 끝나길 기다린다 — 닫고 나면 늦은 응답이 내려간 DOM 환경에서 터진다(WP-1164·WP-1967).
  // 상한 1.5초: 테스트에서 가장 긴 실제 delay(800ms)를 덮는다. 끝내 응답하지 않는 핸들러(new Promise(() => {})·delay('infinite'))는
  // 파일마다 이 상한까지만 기다리게 한다.
  const timeoutMs = 1500
  const settled = await waitForPendingRequests(pendingRequests, { timeoutMs, intervalMs: 10, setTimeout: realSetTimeout })
  if (!settled) console.warn(describePendingRequests(pendingRequests, timeoutMs))
  // request:end 는 XHR 쪽이 응답 본문을 읽고 이벤트(readystatechange·progress·load)를 내기 전에 나므로, 직전에 끝난 요청이
  // 있으면(위에서 기다린 요청 포함) 전달이 끝날 만큼 더 기다린 뒤 서버를 닫는다(settleDelayMs). 아니면 틱 하나만.
  await new Promise((resolve) => realSetTimeout(resolve, settleDelayMs(lastRequestEndedAt, realNow())))
  server.close()
  const wait = toastClosingSeenAt + TOAST_REMOVE_WAIT_MS - realNow()
  if (wait > 0) await new Promise((resolve) => realSetTimeout(resolve, wait))
})

// 페이지 테스트는 jsdom 의 실제 세션 히스토리를 쓴다(renderPage, WP-995). 앞 테스트의 화면이 내려가며(RTL cleanup) 시트·상세가
// history.back() 으로 자기 항목을 닫는데, jsdom 은 이 이동을 타이머 몇 개(이동 예약 → 문서 갱신 → popstate)에 걸쳐 끝낸다 —
// 그대로 두면 다음 테스트가 주소를 정한 뒤 popstate 가 도착해 앞 테스트의 주소로 되돌렸다. 위 afterEach 가 화면을 내린 뒤에도
// 이동은 타이머 몇 개 뒤에 끝나므로, 테스트 시작 전에 밀린 이동을 끝낸다.
// 그다음 앞 테스트가 남긴 알림을 닫힘으로 표시한다(WP-2895) — sonner 2.0.8 은 새 Toaster 가 구독할 때 아직 닫히지 않은 알림을 다시 보내줘서,
// 안 닫으면 앞 테스트의 알림이 다음 테스트 화면에 나타나 「알림이 없다」 단언과 같은 문구 단언을 깼다. 앞 테스트 afterEach 의 늦은 요청 한 틱·
// 밀린 이동 중에 뜬 알림까지 닫으려고 새 Toaster 가 뜨기 직전인 여기 한 곳에서 닫는다(WP-2895 리뷰 후속).
beforeEach(async () => {
  await settleHistory()
  toast.dismiss()
})
