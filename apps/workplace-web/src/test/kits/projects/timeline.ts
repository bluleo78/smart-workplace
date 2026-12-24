// 타임라인 페이지 테스트 공용 도구(WP-980, b1) — 캔버스 흉내와 타임라인 화면 API 목.
// SVAR 간트는 글자 폭을 캔버스 2D 컨텍스트(measureText)로 잰다. jsdom 에는 캔버스가 없어 getContext 가 null 이고
// 간트가 첫 렌더에서 던진다 — 글자 수에 비례한 폭을 돌려주는 흉내 컨텍스트로 바꿔 그리드·막대 DOM 이 그려지게 한다.
// 폭·좌표 자체는 jsdom 에서 의미가 없으므로 이 도구로 띄운 테스트는 위치·크기를 단언하지 않는다(그건 E2E @layout).
import { http, HttpResponse, type RequestHandler } from 'msw'

import type { CycleResponse } from '@/types/cycle'
import type { IssueResponse } from '@/types/issue'
import type { MilestoneResponse } from '@/types/milestone'
import type { MemberResponse } from '@/types/project'

import { createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { createMember, createProject } from '../../../../e2e/factories/project.factory'

export const KEY = 'WP'
export const API = `/api/v1/projects/${KEY}`

// 간트 흉내 크기와 ResizeObserver 상태(stubCanvas) — 크기 측정 시점·폭을 시험이 바꿀 수 있게 모듈에 둔다(WP-3452).
const DEFAULT_GANTT_WIDTH = 1200
let ganttWidth = DEFAULT_GANTT_WIDTH
/** 끊기지 않은 관찰자마다, 관찰 중인 요소의 「지금 알리기」. */
const liveObservers = new Map<object, Map<Element, () => void>>()
/** 보류 중이면 모아 둔 첫 알림, 아니면 null. */
let heldNotices: (() => void)[] | null = null

/**
 * 부른 뒤의 ResizeObserver 첫 알림을 모아 둔다(WP-3452) — 돌려준 함수를 부르면 모아 둔 알림을 내보내고 보류를 끝낸다.
 * 「간트가 차트 폭을 재기 전」을 만든다. 시험이 끝나도 보류가 남지 않게 onTestFinished 로도 풀어 준다(두 번 불러도 된다).
 */
export function holdGanttResize(): () => void {
  heldNotices = []
  return () => {
    const notices = heldNotices
    heldNotices = null
    notices?.forEach((notify) => notify())
  }
}

/** 간트 폭을 바꾸고 관찰 중인 ResizeObserver 에 다시 알린다(창 크기 변경 흉내, WP-3452). null 이면 기본 폭만 되돌린다. */
export function resizeGantt(width: number | null) {
  ganttWidth = width ?? DEFAULT_GANTT_WIDTH
  if (width !== null) liveObservers.forEach((notifies) => notifies.forEach((notify) => notify()))
}

/**
 * 간트가 jsdom 에서 그려지게 한다 — 파일 맨 위에서 한 번 부른다.
 * 1) 캔버스 2D 컨텍스트 흉내: measureText 만 값(글자당 7px)을 주고 나머지 그리기 호출은 무시한다.
 * 2) 간트 안 요소의 크기(기본 1200×800 — 폭은 resizeGantt 로 바꾼다)와, 관찰하면 바로 한 번 알리는 ResizeObserver(holdGanttResize 로 미룬다): SVAR 는 보이는 행 구간(area)을
 *    컨테이너 높이로 정하는데 jsdom 은 늘 0 이라 기본 2행만 그려 펼친 하위 행이 잘렸다. 크기는 간트 안에서만 준다.
 */
export function stubCanvas() {
  const ctx = new Proxy({ measureText: (t: string) => ({ width: t.length * 7 }) } as Record<string, unknown>, {
    get: (o, k) => (k in o ? o[k as string] : () => undefined),
    set: () => true,
  })
  HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as HTMLCanvasElement['getContext']
  const inGantt = (el: Element) => !!el.closest('.timeline-gantt-root')
  for (const [k, size] of [['clientHeight', () => 800], ['offsetHeight', () => 800], ['clientWidth', () => ganttWidth], ['offsetWidth', () => ganttWidth]] as const) {
    Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get(this: HTMLElement) { return inGantt(this) ? size() : 0 } })
  }
  globalThis.ResizeObserver = class {
    private cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb
    }
    observe(el: Element) {
      const notify = () => {
        const entry = { target: el, contentRect: { width: ganttWidth, height: 800 } } as unknown as ResizeObserverEntry
        this.cb([entry], this as unknown as ResizeObserver)
      }
      const mine = liveObservers.get(this) ?? new Map<Element, () => void>()
      liveObservers.set(this, mine.set(el, notify))
      // 알리기 전에 관찰이 끊긴 요소에는 실제 브라우저처럼 알리지 않는다.
      const first = () => { if (liveObservers.get(this)?.get(el) === notify) notify() }
      if (heldNotices) heldNotices.push(first)
      else setTimeout(first, 0)
    }
    unobserve(el: Element) {
      liveObservers.get(this)?.delete(el)
    }
    disconnect() {
      liveObservers.delete(this)
    }
  }
}

/** 사이클 응답 한 건. */
export function cycle(overrides: Partial<CycleResponse>): CycleResponse {
  return { id: 7, projectId: 1, name: '사이클 7', goal: null, startDate: '2026-07-01', endDate: '2026-07-14', status: 'ACTIVE', capacityMinutes: null, createdAt: '', updatedAt: '', ...overrides }
}

/** 마일스톤 응답 한 건. */
export function milestone(overrides: Partial<MilestoneResponse>): MilestoneResponse {
  return { id: 1, projectId: 1, name: 'v1 출시', dueDate: '2026-08-01', description: null, createdAt: '', updatedAt: '', ...overrides }
}

type TimelineApiOptions = {
  issues?: IssueResponse[]
  members?: MemberResponse[]
  cycles?: CycleResponse[]
  milestones?: MilestoneResponse[]
  viewerIsMember?: boolean
}

/**
 * 타임라인 화면 GET 목 — 프로젝트·멤버·이슈 검색·사이클·마일스톤·의존. 이슈 검색 URL 은 searches 에 쌓는다(필터 → 쿼리 단언용).
 * 쓰기 요청(PATCH 등)은 테스트가 handlers 앞에 따로 둔다.
 */
export function timelineApi(opts: TimelineApiOptions = {}) {
  const searches: URL[] = []
  const handlers: RequestHandler[] = [
    http.get(API, () => HttpResponse.json(createProject({ key: KEY, viewerIsMember: opts.viewerIsMember ?? true }))),
    // 마일스톤 관리는 프로젝트 OWNER 만(WP-1008) — 멤버로 보는 기본 시나리오는 로그인 사용자(id 1)를 OWNER 로 둔다.
    http.get(`${API}/members`, () => HttpResponse.json(opts.members ?? ((opts.viewerIsMember ?? true) ? [createMember({ userId: 1, role: 'OWNER' })] : []))),
    http.get(`${API}/issues`, ({ request }) => {
      searches.push(new URL(request.url))
      return HttpResponse.json(createIssueSearchResponse(opts.issues ?? []))
    }),
    http.get(`${API}/cycles`, () => HttpResponse.json(opts.cycles ?? [])),
    http.get(`${API}/milestones`, () => HttpResponse.json(opts.milestones ?? [])),
    http.get(`${API}/issue-dependencies`, () => HttpResponse.json([])),
  ]
  return { handlers, searches }
}
