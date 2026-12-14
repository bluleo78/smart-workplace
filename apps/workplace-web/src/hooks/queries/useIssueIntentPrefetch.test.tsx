// @vitest-environment jsdom
// 파일이 .tsx 인 이유: MSW 서버(setup.ts)는 vitest 의 dom 프로젝트(.tsx)에만 깔려 있고 node 프로젝트(.ts)에는 없다.
// useIssueIntentPrefetch (WP-2816) — 행을 스치기만 할 때는 요청을 내지 않고, 잠깐 머문 뒤에·포커스·누름에만 미리 받는다.
// 요청 수는 MSW 계수기로 센다(prefetchIssueOnIntent·api 를 목으로 끊지 않는다). 타이머는 실제 시간으로 기다린다 — MSW 응답과 fake timer 가 섞이지 않게.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { FocusEvent, PointerEvent, ReactNode } from 'react'
import { describe, expect, it } from 'vitest'

import { countIssueRequests, NO_ISSUE_REQUESTS } from '@/test/msw/issueRequestCounter'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { INTENT_PREFETCH_DELAY_MS, useIssueIntentPrefetch } from './useIssueIntentPrefetch'

const detail = createIssueDetail({ summary: createIssue({ id: 77, projectKey: 'WP', number: 1 }) })
const target = { projectKey: 'WP', number: 1, issueId: 77 }

function setup(t: typeof target | null = target) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  const counts = countIssueRequests(detail)
  const view = renderHook(() => useIssueIntentPrefetch(t), { wrapper })
  return { counts, qc, ...view }
}

// 핸들러에 넘길 가짜 이벤트 — 판정에 쓰는 필드(pointerType·button·target/currentTarget)만 채운다.
const mouse = (button = 0) => ({ pointerType: 'mouse', button }) as unknown as PointerEvent<Element>
const touch = () => ({ pointerType: 'touch', button: 0 }) as unknown as PointerEvent<Element>
const rowEl = document.createElement('tr')
const selfFocus = () => ({ target: rowEl, currentTarget: rowEl }) as unknown as FocusEvent<Element>
const childFocus = (child: Element) => ({ target: child, currentTarget: rowEl }) as unknown as FocusEvent<Element>

/** 지연이 지나고도 한 틱 더 — 늦게 나가는 요청이 있었다면 잡히게 한다. */
const pastDelay = () => new Promise((r) => setTimeout(r, INTENT_PREFETCH_DELAY_MS + 60))

describe('useIssueIntentPrefetch', () => {
  it('pointerenter_requestsOnlyAfterDelay', async () => {
    const { counts, qc, result } = setup()
    result.current.onPointerEnter(mouse())
    // 지연 안에는 조회가 시작되지 않는다.
    expect(qc.isFetching()).toBe(0)
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }))
  })

  it('pointerenterThenLeaveBeforeDelay_sendsNoRequest', async () => {
    const { counts, result } = setup()
    result.current.onPointerEnter(mouse())
    result.current.onPointerLeave()
    await pastDelay()
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  it('focus_requestsImmediatelyAndCancelsPendingTimer', async () => {
    const { counts, result } = setup()
    result.current.onPointerEnter(mouse())
    result.current.onFocus(selfFocus())
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }))
    await pastDelay()
    // 대기 중이던 호버 타이머가 취소돼 한 번 더 나가지 않는다.
    expect(counts).toMatchObject({ detail: 1, workflow: 1 })
  })

  it('pointerdown_requestsImmediately', async () => {
    const { counts, qc, result } = setup()
    result.current.onPointerDown(mouse())
    // 부른 그 자리에서 이미 조회가 시작됐다 — 호버 지연을 거치지 않는다(시간에 기대지 않는 판정).
    expect(qc.isFetching()).toBeGreaterThan(0)
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }))
  })

  it('pointerdownThenEnterTimer_requestsOnce', async () => {
    const { counts, result } = setup()
    result.current.onPointerEnter(mouse())
    result.current.onPointerDown(mouse())
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }))
    await pastDelay()
    expect(counts).toMatchObject({ detail: 1, workflow: 1 })
  })

  it('unmountBeforeDelay_sendsNoRequest', async () => {
    const { counts, result, unmount } = setup()
    result.current.onPointerEnter(mouse())
    unmount()
    await pastDelay()
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  it('nullTarget_handlersAreNoOps', async () => {
    const { counts, result } = setup(null)
    result.current.onPointerEnter(mouse())
    result.current.onFocus(selfFocus())
    result.current.onPointerDown(mouse())
    result.current.onPointerLeave()
    await pastDelay()
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  it('enterTwiceInARow_restartsTimerAndRequestsOnce', async () => {
    const { counts, result } = setup()
    result.current.onPointerEnter(mouse())
    result.current.onPointerEnter(mouse())
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }))
    await pastDelay()
    expect(counts).toMatchObject({ detail: 1, workflow: 1 })
  })

  // /code-review 지적(WP-2816) — 터치 스크롤·우클릭·행 안 컨트롤 포커스는 「연다」는 신호가 아니라 요청하지 않는다.
  it('touchPointer_enterAndDown_sendNoRequest', async () => {
    const { counts, result } = setup()
    result.current.onPointerEnter(touch())
    result.current.onPointerDown(touch())
    await pastDelay()
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  it('nonPrimaryButtonDown_sendsNoRequest', async () => {
    const { counts, result } = setup()
    result.current.onPointerDown(mouse(2))
    await pastDelay()
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  it('focusFromInnerControl_sendsNoRequest_butLinkFocusDoes', async () => {
    const { counts, result } = setup()
    result.current.onFocus(childFocus(document.createElement('input')))
    result.current.onFocus(childFocus(document.createElement('button')))
    await pastDelay()
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
    result.current.onFocus(childFocus(document.createElement('a')))
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }))
  })
})
