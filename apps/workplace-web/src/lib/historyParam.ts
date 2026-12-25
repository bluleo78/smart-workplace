// "깊은 화면" 히스토리 판정 — useHistoryParam 의 열기·닫기 규칙을 순수 함수로 둔다(WP-205).
// 왜: 웹앱 back(엣지 스와이프·Android back)은 history.back() 이라, 깊은 화면은 반드시 자기 히스토리 항목을 가져야
// 그 화면만 닫힌다. 판정을 react-router 밖으로 빼 vitest(node·DOM 라이브러리 없음)로 고정하고, 훅은 실행만 한다.
// 되돌아가는 닫기(go)는 history.go 대신 상위 창의 목표 항목으로 곧장 간다(traverseAppHistory, WP-3430).

export type HistoryParamMode = 'query' | 'state'
export type RouterState = Record<string, unknown> | null

export interface HistoryParamOptions {
  /** 열 때·콜드 닫기 때 함께 지울 쿼리 키(예: 드로워 안 폴더 `filesFolder`). */
  clear?: readonly string[]
  /** query = `?key=value`(기본), state = 같은 URL 에 router state 로만 표시(전역 오버레이). */
  mode?: HistoryParamMode
  /**
   * 열림 마크가 없을 때(링크·알림·주소로 처음부터 열린 화면)의 닫기 — back(기본) = idx>0 이면 -1(출발 화면으로),
   * replace = 항목 수를 그대로 두고 키(+clear)만 지운다. 다른 오버레이 위에 겹친 화면(개인 작업 모달 위 채팅 서랍, WP-1374)은
   * 뒤로 가면 아래 오버레이까지 닫혀 버리므로 replace 를 쓴다.
   */
  unmarkedClose?: 'back' | 'replace'
}

/** 현재 위치 스냅숏 — location.search·location.state 와 BrowserRouter 가 history.state 에 심는 idx. */
export interface HistorySnapshot {
  search: string
  state: unknown
  idx: number | null
}

/** 훅이 navigate 로 옮길 실행 계획. */
export type HistoryPlan =
  | { kind: 'none' }
  | { kind: 'go'; delta: number }
  | { kind: 'push' | 'replace'; search: string; state: RouterState }

/** 열림 마크 키 — 값은 "열기"로 push 한 항목의 history.state.idx(openIdx). 하위 push 는 state 를 spread 해 이어받는다. */
export const markKey = (key: string) => `historyParam:${key}`

/** 「제자리 닫기」 표식 키 — 열린 채 아래 화면의 주소(거르기·검색어)가 바뀌었다(WP-3417). */
const closeInPlaceKey = (key: string) => `historyParamInPlace:${key}`

/**
 * 화면을 연 채 아래 화면의 주소(거르기·검색어)를 바꿀 때 실을 state — 열림 마크는 이어받고 「제자리 닫기」 표식을 더한다.
 * 왜: 닫기가 연 시점 직전 항목까지 되돌아가면 그 뒤에 바꾼 거르기도 함께 되돌아간다(WP-3417). 표식이 있으면 planClose 가 키만 지운다.
 */
export function withCloseInPlace(state: unknown, key: string): RouterState {
  return { ...asState(state), [closeInPlaceKey(key)]: true }
}

export function asState(state: unknown): RouterState {
  return state && typeof state === 'object' ? (state as Record<string, unknown>) : null
}

/** 앱 안에서 "열기"(push)로 연 항목인가 — 열림 마크 유무. 전환(replace)·하위 push 는 마크를 이어받고,
 *  콜드 딥링크(홈 위젯·알림·새 탭)는 마크가 없다. 같은 쿼리라도 출처에 따라 화면 해석이 갈릴 때 쓴다(WP-218). */
export function hasOpenMark(state: unknown, key: string): boolean {
  return typeof asState(state)?.[markKey(key)] === 'number'
}

/**
 * 열림 마크의 값(열 때 심은 idx) — 같은 출처의 push 인지 값으로 비교할 때 쓴다(WP-2686 반려 3차).
 * 마크가 없으면 null. `location.key` 는 state 모드 겹침 push(AI 패널·시트)마다 새로 생겨 같은 항목도 다르게 보이고,
 * 마크 값은 겹침 push 가 state 를 이어받아 그대로라 출처를 가리는 데 쓸 수 있다.
 */
export function readOpenMark(state: unknown, key: string): number | null {
  const v = asState(state)?.[markKey(key)]
  return typeof v === 'number' ? v : null
}

/**
 * 어느 화면이든 「열기」(push)로 연 항목인가 — 키를 모르는 쪽이 state 에 열림 마크가 하나라도 있는지 본다.
 * 같은 주소에 표식만 단 시트·오버레이 push(state 모드)를 링크로 같은 주소에 다시 들어온 push 와 가를 때 쓴다(WP-2083 — 이슈 목록 기억).
 */
export function hasAnyOpenMark(state: unknown): boolean {
  const prefix = markKey('')
  return Object.entries(asState(state) ?? {}).some(([k, v]) => k.startsWith(prefix) && typeof v === 'number')
}

/** URLSearchParams → location.search 문자열(비면 '' — `?` 만 남지 않게). */
export function toSearch(params: URLSearchParams): string {
  const s = params.toString()
  return s ? `?${s}` : ''
}

/** 현재 값 — query 모드는 ?key, state 모드는 state[key](문자열만). */
export function readHistoryParam(
  snap: Pick<HistorySnapshot, 'search' | 'state'>,
  key: string,
  mode: HistoryParamMode = 'query',
): string | null {
  if (mode === 'state') {
    const v = asState(snap.state)?.[key]
    return typeof v === 'string' ? v : null
  }
  return new URLSearchParams(snap.search).get(key)
}

/**
 * 열기·전환 계획.
 * - 같은 값: 무동작(재클릭으로 항목이 쌓이지 않게).
 * - 이미 열림(다른 값): replace + 마크 보존 — 2단 화면에서 행을 바꿀 때마다 back 이 늘지 않게.
 * - 닫힘: push + 마크 = 현재 idx + 1. react-router push 가 `index = getIndex() + 1` 로 새 항목 idx 를 정하므로
 *   push 직전에 결정적으로 안다(별도 replace 로 마크를 심지 않는다 — 그 사이 back 이 오면 마크 없는 항목이 남는다).
 */
export function planOpen(snap: HistorySnapshot, key: string, value: string, opts: HistoryParamOptions = {}): HistoryPlan {
  const current = readHistoryParam(snap, key, opts.mode)
  if (current === value) return { kind: 'none' }
  if (current != null) return { kind: 'replace', ...openedLocation(snap, key, value, opts) }
  return planPushOpen(snap, key, value, opts)
}

/** 계획 중 navigate 로 옮기는 한 단계(push·replace) — 단계 종류를 타입으로 고정할 때 쓴다. */
type NavPlan<K extends 'push' | 'replace'> = { kind: K; search: string; state: RouterState }

/** 연 화면의 주소·state — query 모드는 clear 를 지우고 ?key=value, state 모드는 state[key]=value. 마크는 붙이지 않는다. */
function openedLocation(
  snap: Pick<HistorySnapshot, 'search' | 'state'>,
  key: string,
  value: string,
  opts: HistoryParamOptions,
): { search: string; state: RouterState } {
  const mode = opts.mode ?? 'query'
  let search = snap.search
  if (mode === 'query') {
    const params = new URLSearchParams(snap.search)
    for (const k of opts.clear ?? []) params.delete(k)
    params.set(key, value)
    search = toSearch(params)
  }
  const valueState = mode === 'state' ? { [key]: value } : {}
  return { search, state: { ...asState(snap.state), ...valueState } }
}

/** 닫힌 화면에서 여는 push — 마크 = 현재 idx + 1(planOpen 의 닫힘 분기·planUnmarkedEntry 의 두 번째 단계가 함께 쓴다). */
function planPushOpen(snap: HistorySnapshot, key: string, value: string, opts: HistoryParamOptions): NavPlan<'push'> {
  const { search, state } = openedLocation(snap, key, value, opts)
  return { kind: 'push', search, state: { ...state, [markKey(key)]: (snap.idx ?? 0) + 1 } }
}

/**
 * 닫기 계획 — ‹·✕·ESC·바깥 클릭 공통. 원칙: ‹ = 시스템 back.
 * 0. 「제자리 닫기」 표식(withCloseInPlace)이 있으면 3 과 같다 — 연 뒤에 바꾼 거르기를 되돌리지 않는다.
 * 1. 마크(openIdx ≤ 현재 idx)가 있으면 연 시점 직전까지 한 번에 되돌린다(하위 push 가 쌓여도 한 번에).
 * 2. 마크 없고 idx>0 이면 -1 — 다른 화면 링크로 들어온 경우 출발 화면으로(시스템 back 과 같다).
 * 3. 콜드 진입(푸시 알림·주소 붙여넣기)이면 키(+clear 하위 키)만 지우고 replace — 다른 쿼리를 보존해 앱 밖으로 나가지 않는다.
 * opts.unmarkedClose='replace' 면 2 를 건너뛰고 마크가 없거나 맞지 않으면(낡은 마크) 언제나 3 이다.
 */
export function planClose(snap: HistorySnapshot, key: string, opts: HistoryParamOptions = {}): HistoryPlan {
  const mode = opts.mode ?? 'query'
  if (readHistoryParam(snap, key, mode) == null) return { kind: 'none' }
  const prev = asState(snap.state)
  if (prev?.[closeInPlaceKey(key)]) return planColdClose(snap, key, opts)
  const openIdx = prev?.[markKey(key)]
  if (typeof openIdx === 'number' && snap.idx != null && openIdx >= 1 && openIdx <= snap.idx) {
    return { kind: 'go', delta: openIdx - 1 - snap.idx }
  }
  if (opts.unmarkedClose !== 'replace' && snap.idx != null && snap.idx > 0) return { kind: 'go', delta: -1 }
  return planColdClose(snap, key, opts)
}

/**
 * 콜드 닫기(planClose 3번) — 키(+clear 하위 키)와 key 의 마크·표식만 지우고 replace. 다른 쿼리·router state 는 보존한다.
 * go 계획으로 돌아가지 못할 때 훅의 대안이기도 하다(WP-3430).
 */
export function planColdClose(snap: Pick<HistorySnapshot, 'search' | 'state'>, key: string, opts: HistoryParamOptions): NavPlan<'replace'> {
  const mode = opts.mode ?? 'query'
  let search = snap.search
  if (mode === 'query') {
    const params = new URLSearchParams(snap.search)
    params.delete(key)
    for (const k of opts.clear ?? []) params.delete(k)
    search = toSearch(params)
  }
  return { kind: 'replace', search, state: stripHistoryKey(snap.state, key, mode) }
}

/** 마크 없는 진입을 「화면 → 열기」 두 항목으로 펴는 계획 — 먼저 replace, 이어서 push. */
export type UnmarkedEntryPlan = readonly [NavPlan<'replace'>, NavPlan<'push'>]

/**
 * 링크·알림·주소로 처음부터 열린 채(`?key=value`, 열림 마크 없음) 들어온 항목을 「아래 화면에 먼저 들어간 뒤 열었다」로 바꾸는 계획(WP-1414).
 * 왜: 마크 없는 닫기는 출발 화면으로 -1 이라(planClose 2번), 알림으로 이슈 채팅에 들어와 서랍을 닫으면 이슈가 아니라 알림 전 화면으로 돌아갔다.
 * 1. replace — 콜드 닫기(planClose 3번)와 같다: 현재 항목에서 key(+clear 하위 키)와 key 의 마크만 뺀다(경로·다른 쿼리·다른 router state 보존).
 * 2. push — 그 위에서 앱 안 「열기」와 똑같이 지금 값으로 연다(planOpen 의 닫힘 분기 — 마크 = 현재 idx + 1).
 * 결과: 출발 화면 → 아래 화면 → 열린 화면(마크). 닫기는 아래 화면으로, 한 번 더 뒤로 가면 출발 화면으로 간다. 새 탭(idx 0)도 같은 모양이 된다.
 * 닫혀 있거나 이미 마크가 있으면(앱 안에서 연 항목·새로고침·이 계획을 실행한 뒤) null — 그래서 두 번 실행돼도 항목이 더 쌓이지 않는다.
 * 두 단계를 타입이 정해진 헬퍼로 바로 만들어, 단계 종류가 어긋나는 경우가 생기지 않는다.
 */
export function planUnmarkedEntry(snap: HistorySnapshot, key: string, opts: HistoryParamOptions = {}): UnmarkedEntryPlan | null {
  const value = readHistoryParam(snap, key, opts.mode)
  if (value == null || hasOpenMark(snap.state, key)) return null
  const base = planColdClose(snap, key, opts)
  return [base, planPushOpen({ search: base.search, state: base.state, idx: snap.idx }, key, value, opts)]
}

/**
 * router state 에서 key 의 열림 마크와 「제자리 닫기」 표식(state 모드면 key 자체도)를 뺀 사본. 남는 게 없으면 null.
 * 콜드 닫기·새로고침 뒤 남은 표식 정리가 함께 쓴다 — 다른 state 는 보존한다.
 */
export function stripHistoryKey(state: unknown, key: string, mode: HistoryParamMode = 'query'): RouterState {
  const rest: Record<string, unknown> = { ...asState(state) }
  delete rest[markKey(key)]
  delete rest[closeInPlaceKey(key)]
  if (mode === 'state') delete rest[key]
  return Object.keys(rest).length > 0 ? rest : null
}

/** 숫자 id 파라미터 해석 — 양의 정수만 인정하고, 비었거나 잘못된 값은 null(닫힘). */
export function parseId(v: string | null): number | null {
  if (v == null) return null
  const n = Number(v)
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * 닫기 중복 방지 — 같은 위치(location.key)에서 온 두 번째 닫기를 거절한다(‹ 연타·ESC+onOpenChange).
 * 위치가 바뀌면(닫힘 되돌림·forward 로 다시 열림) reset 해야 한다 — 안 풀면 forward 로 돌아온 같은 key 에서 닫기가 영영 무시된다.
 */
export function createCloseGuard() {
  let closedKey: string | null = null
  return {
    claim(locationKey: string): boolean {
      if (closedKey === locationKey) return false
      closedKey = locationKey
      return true
    },
    reset(): void {
      closedKey = null
    },
  }
}

// ── window.history.state 직접 접근은 아래 헬퍼로만 한다 ──
// react-router v7 BrowserRouter 는 history.state 를 { usr: router state, key: 위치 key, idx: 위치 번호 } 로 둔다.
type BrowserHistoryState = { usr?: unknown; key?: unknown; idx?: unknown } | null

function rawHistoryState(): BrowserHistoryState {
  return window.history.state as BrowserHistoryState
}

/**
 * BrowserRouter 가 history.state 에 심는 현재 위치 번호. 없으면(라우터 밖 상태) null.
 * useHistoryParam·useIssueOrigin(#885)이 함께 쓰는 단일 헬퍼 — 판정 함수와 달리 window 를 읽으므로 호출 시점에만 평가한다.
 */
export function currentHistoryIdx(): number | null {
  const idx = rawHistoryState()?.idx
  return typeof idx === 'number' ? idx : null
}

/** 지금 브라우저가 가리키는 위치 key — react-router 와 같은 규칙(없거나 빈 값이면 "default"). 낡은 콜백 판별용. */
export function liveHistoryKey(): string {
  const key = rawHistoryState()?.key
  return typeof key === 'string' && key ? key : 'default'
}

/**
 * 지금 브라우저 주소의 쿼리 — useSearchParams 의 값(과 setter 의 prev)은 마지막으로 그려진 렌더의 것이라,
 * URL 바꾸기(transition)가 화면에 닿기 전이나 비동기 응답 뒤에 쓰는 쪽은 이것을 기준으로 해야 방금 바뀐 URL 을 되돌리지 않는다(WP-955).
 */
export function liveSearchParams(): URLSearchParams {
  return new URLSearchParams(window.location.search)
}

/** 지금 브라우저 항목의 router state(usr). popstate 처럼 라우터 갱신 전 시점에 읽을 때 쓴다. */
export function currentHistoryState(): RouterState {
  return asState(rawHistoryState()?.usr)
}

/** 지금 브라우저 항목에 state 모드 표식이 있는지 — 라우터 위치 갱신(transition)보다 빠른 history.state 로 판정(WP-209). */
export function hasLiveStateMark(key: string): boolean {
  return readHistoryParam({ search: '', state: currentHistoryState() }, key, 'state') != null
}

/** lib.dom 버전에 기대지 않게, 쓰는 만큼만 적은 Navigation API 타입. */
type AppNavigation = {
  entries(): { key: string }[]
  currentEntry: { index: number } | null
  traverseTo(key: string): { committed: Promise<unknown>; finished: Promise<unknown> }
}

/**
 * 상위 창 기록에서 지금보다 delta 칸 떨어진 항목으로 곧장 이동한다(WP-3430).
 * 왜: iframe(HTML 미리보기) 안의 `#` 이동은 브라우저 뒤로 가기 기록에 칸을 쌓지만 상위 창의 idx 는 그대로라,
 * history.go(delta) 는 iframe 만 되돌리고 화면이 안 닫힌다. Navigation API 의 항목 목록은 상위 창 것만이라 그 칸을 건너뛴다.
 * null = 이동하지 않았다 — API 가 없거나 항목 목록에 목표가 없다(기록 상한으로 밀려남, WebKit 복원 탭 등).
 * 그래도 history.go 로는 갈 수 있을 수 있어, 호출부는 go 를 먼저 해 본다.
 * Promise 는 committed·finished 를 함께 기다린다(하나만 잡으면 끊겼을 때 나머지가 unhandled rejection 이 된다).
 */
export function traverseAppHistory(delta: number): Promise<unknown> | null {
  const navigation = (window as unknown as { navigation?: AppNavigation }).navigation
  if (!navigation?.currentEntry) return null
  const target = navigation.entries()[navigation.currentEntry.index + delta]
  if (!target) return null
  const { committed, finished } = navigation.traverseTo(target.key)
  return Promise.all([committed, finished])
}

/** traverseTo 를 못 쓸 때(API 없음 · 목표 항목이 목록에 없음), go 가 먹지 않았다고 보고 대안을 쓰기까지 기다리는 시간(WP-3430). */
const GO_FALLBACK_MS = 300

/**
 * 앱 기록을 delta 칸 되돌린다 — 상위 창의 목표 항목으로 곧장(traverseAppHistory), 못 쓰면 go(delta),
 * 그래도 부른 위치에 그대로면 onStuck(WP-3430·WP-3454).
 * onStuck 은 아직 부른 그 위치에 머물러 있을 때만 부른다 — 이미 옮겨 갔으면 남의 화면을 바꾸게 된다.
 */
export function goInAppHistory(delta: number, go: (delta: number) => void, onStuck?: () => void): void {
  const startKey = liveHistoryKey()
  const fallback = () => {
    if (liveHistoryKey() === startKey) onStuck?.()
  }
  const traversal = traverseAppHistory(delta)
  if (traversal) {
    // 다른 이동에 끊기는 등으로 거절되면 대안으로 넘어간다.
    traversal.catch(fallback)
    return
  }
  // 목표 항목이 없을 때도 바로 대안을 쓰지 않고 go 를 먼저 해 본다 — WebKit 의 복원·폐기 탭은 entries() 에 현재 항목만 있어도
  // history.state(idx·마크)가 남아 go 로는 원래 목록에 돌아갈 수 있다.
  // go 는 결과를 알려주지 않는다 — 잠시 뒤에도 popstate 가 없고 같은 위치면 먹지 않은 것으로 본다. go 를 되풀이하지는 않는다.
  // 상위 창에 popstate 가 오면 go 가 먹은 것이라 거둔다(iframe 만 되돌아가면 오지 않는다). 거두지 않으면 곧바로
  // 앞으로 가기로 돌아온 화면(같은 key)에 대안을 다시 쓴다.
  const cancel = () => window.clearTimeout(timer)
  const timer = window.setTimeout(() => {
    window.removeEventListener('popstate', cancel)
    fallback()
  }, GO_FALLBACK_MS)
  window.addEventListener('popstate', cancel, { once: true })
  go(delta)
}

/**
 * 「히스토리 항목이 걷히고 위치 key 가 따라왔는가」(WP-1511) — 시트가 넣은 state 표식 항목이 걷혔고(표식 없음),
 * 브라우저가 가리키는 key 가 렌더한 위치 key 와 같을 때 true. 브라우저가 이미 돌아갔어도 라우터 위치가 따라오기 전이면 false 라
 * 그동안 부르는 히스토리 push 가 낡은 위치에서 헛돌지 않는다(타이머로 추정하지 않는다). useAfterEntryWithdrawn 이 이 판정으로 미룬 일을 실행한다.
 */
export function isHistoryEntryWithdrawn(stateKey: string, renderedLocationKey: string): boolean {
  return !hasLiveStateMark(stateKey) && liveHistoryKey() === renderedLocationKey
}
