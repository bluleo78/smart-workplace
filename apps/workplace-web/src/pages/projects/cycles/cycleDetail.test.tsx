// 사이클 상세(WP-2504) — 끝난·진행 중 사이클의 완료/이월 이슈를 에픽별·유형별로 보는 화면 테스트.
import { act, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import CycleDetailPage from '@/pages/projects/cycles/CycleDetailPage'
import { atRoute } from '@/test/kits/projects/atRoute'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { cycleReviewApi, KEY, reviewItem, reviewResponse } from '@/test/msw/cycleReviewHandlers'
import { renderScreen } from '@/test/renderScreen'
import type { CycleReviewResponse } from '@/types/cycle'

import { createCycle } from '../../../../e2e/factories/cycle.factory'
import { systemTypes } from '../../../../e2e/factories/issueType.factory'
import { projectIssuesPath } from '../../../lib/projectTabPaths'

const epic = (number: number, title: string) => ({
  number,
  title,
  type: { id: 6, name: 'EPIC', colorToken: 'INDIGO', icon: 'Flag' as const },
})

/** 끝난 사이클 결과 — 완료 3(에픽 결제 2·에픽 없음 1, 그중 취소 1)·이월 2(넘김 1·넘기지 않음 1). */
function endedReview(): CycleReviewResponse {
  const completed = [
    reviewItem({ number: 1, title: '결제 API', parent: epic(10, '결제 개편'), closedAt: '2026-11-20T03:00:00Z' }),
    reviewItem({ number: 2, title: '결제 화면', parent: epic(10, '결제 개편'), status: 'CANCELED', statusName: '취소', closedAt: '2026-11-21T03:00:00Z' }),
    reviewItem({ number: 3, title: '버그 수정', type: { id: 2, name: 'BUG', colorToken: 'RED', icon: 'Bug' }, closedAt: '2026-11-22T03:00:00Z' }),
  ]
  const rest = [
    reviewItem({ number: 4, title: '미룬 일', status: 'TODO', statusName: '할 일', outcome: 'CARRIED', targetCycle: { id: 8, name: '스프린트 14', status: 'ACTIVE' } }),
    reviewItem({ number: 5, title: '접은 일', status: 'TODO', statusName: '할 일', outcome: 'NOT_CARRIED' }),
  ]
  return reviewResponse({
    cycle: createCycle({ id: 7, name: '스프린트 13', status: 'COMPLETED', startDate: '2026-11-17', endDate: '2026-11-30', completedAt: '2026-12-01T02:00:00Z', goal: '결제 안정화' }),
    completed,
    rest,
    summary: { total: 5, completed: 3, rest: 2, notCarried: 1, carriedTo: [{ cycle: { id: 8, name: '스프린트 14', status: 'ACTIVE' }, count: 1 }] },
  })
}

function open(api: ReturnType<typeof cycleReviewApi>, cycleId: string | number = 7) {
  return renderScreen(atRoute('/projects/:key/cycles/:cycleId', <CycleDetailPage />), {
    path: `/projects/${KEY}/cycles/${cycleId}`,
    handlers: [...api.handlers, ...shellHandlers],
  })
}

describe('사이클 상세', () => {
  test('끝난 사이클 — 머리·기간·목표·진행·요약·탭', async () => {
    open(cycleReviewApi(endedReview()))
    expect(await screen.findByRole('heading', { name: '스프린트 13' })).toBeInTheDocument()
    const period = screen.getByTestId('cycle-period')
    expect(period).toHaveTextContent('2026-11-17 ~ 2026-11-30')
    expect(period).toHaveTextContent('완료 처리 12월 1일')
    expect(screen.getByTestId('cycle-goal')).toHaveTextContent('결제 안정화')
    expect(screen.getByTestId('cycle-progress-7')).toHaveTextContent('3/5 완료 (60%)')
    expect(screen.getByTestId('cycle-review-summary')).toHaveTextContent('기간 안 완료 3 · 이월 2(스프린트 14 로 1 · 넘기지 않음 1)')
    expect(screen.getByTestId('cycle-tab-completed')).toHaveTextContent('완료 3')
    expect(screen.getByTestId('cycle-tab-rest')).toHaveTextContent('이월 2')
  })

  test('에픽별 기본 — 묶음 머리·완료일 메타·취소 행은 흐린 제목', async () => {
    open(cycleReviewApi(endedReview()))
    const group = await screen.findByTestId('cycle-group-epic-10')
    expect(group).toHaveTextContent('결제 개편')
    expect(group).toHaveTextContent('2')
    expect(screen.getByTestId('cycle-issue-1-meta')).toHaveTextContent('11월 20일 완료')
    expect(screen.getByText('결제 화면')).toHaveClass('text-muted-foreground')
    expect(screen.getByText('결제 API')).not.toHaveClass('text-muted-foreground')
    expect(screen.getByTestId('cycle-group-epic-none')).toHaveTextContent('에픽 없음')
  })

  test('이월 탭 — 이월 결과 문구', async () => {
    const view = open(cycleReviewApi(endedReview()))
    await view.user.click(await screen.findByTestId('cycle-tab-rest'))
    expect(await screen.findByTestId('cycle-issue-4-meta')).toHaveTextContent('스프린트 14 로 넘김')
    expect(screen.getByTestId('cycle-issue-5-meta')).toHaveTextContent('넘기지 않음')
  })

  test('유형별로 바꾸면 묶음이 바뀌고 다음에 열어도 기억한다', async () => {
    const view = open(cycleReviewApi(endedReview()))
    await view.user.click(await screen.findByTestId('cycle-groupby-type'))
    expect(await screen.findByTestId('cycle-group-1')).toHaveTextContent('태스크')
    expect(screen.getByTestId('cycle-group-2')).toHaveTextContent('버그')
    expect(screen.queryByTestId('cycle-group-epic-10')).not.toBeInTheDocument()
    expect(localStorage.getItem('cycleDetail.groupBy')).toBe('type')
    view.unmount()
    open(cycleReviewApi(endedReview()))
    expect(await screen.findByTestId('cycle-groupby-type')).toHaveAttribute('aria-pressed', 'true')
  })

  test('유형별인데 유형 목록이 아직 로딩 중이면 「유형 없음」 대신 로딩 중을 보인다', async () => {
    localStorage.setItem('cycleDetail.groupBy', 'type')
    const api = cycleReviewApi(endedReview())
    const slowTypes = http.get(`/api/v1/projects/${KEY}/types`, async () => {
      await delay(300)
      return HttpResponse.json(systemTypes())
    })
    renderScreen(atRoute('/projects/:key/cycles/:cycleId', <CycleDetailPage />), {
      path: `/projects/${KEY}/cycles/7`,
      handlers: [slowTypes, ...api.handlers, ...shellHandlers],
    })
    await screen.findByTestId('cycle-groupby-type')
    expect(screen.getByText('로딩 중…')).toBeInTheDocument()
    expect(screen.queryByText('유형 없음')).not.toBeInTheDocument()
    expect(await screen.findByTestId('cycle-group-2')).toHaveTextContent('버그')
    expect(screen.queryByText('유형 없음')).not.toBeInTheDocument()
  })

  test('유형별인데 유형 목록을 못 받으면 「유형 없음」 묶음 대신 오류를 보인다', async () => {
    localStorage.setItem('cycleDetail.groupBy', 'type')
    const api = cycleReviewApi(endedReview())
    const failTypes = http.get(`/api/v1/projects/${KEY}/types`, () => HttpResponse.json({ message: 'x' }, { status: 500 }))
    renderScreen(atRoute('/projects/:key/cycles/:cycleId', <CycleDetailPage />), {
      path: `/projects/${KEY}/cycles/7`,
      handlers: [failTypes, ...api.handlers, ...shellHandlers],
    })
    expect(await screen.findByText('이슈 유형을 불러오지 못했습니다. 에픽별로 바꿔 보세요.')).toBeInTheDocument()
    expect(screen.queryByText('유형 없음')).not.toBeInTheDocument()
  })

  test('다른 사이클로 주소만 바뀌면 탭이 「완료」로 돌아간다', async () => {
    const api = cycleReviewApi(endedReview())
    renderScreen(atRoute('/projects/:key/cycles/:cycleId', <CycleDetailPage />), {
      path: `/projects/${KEY}/cycles/7`,
      handlers: [...api.handlers, ...shellHandlers],
    })
    const restTab = await screen.findByTestId('cycle-tab-rest')
    act(() => restTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    await waitFor(() => expect(restTab).toHaveAttribute('data-state', 'active'))
    // 같은 라우트에서 cycleId 만 바뀐다(링크·뒤로 가기) — 화면 인스턴스가 그대로 쓰인다.
    act(() => {
      window.history.pushState({}, '', `/projects/${KEY}/cycles/8`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(() => expect(screen.getByTestId('cycle-tab-completed')).toHaveAttribute('data-state', 'active'))
  })

  test('진행 중 사이클 — 완료·남은, 남은 탭엔 상태 배지', async () => {
    const rest = [1, 2, 3].map((n) => reviewItem({ number: n, status: 'IN_PROGRESS', statusName: '리뷰 중' }))
    const body = reviewResponse({
      cycle: createCycle({ id: 7, name: '스프린트 14', status: 'ACTIVE' }),
      ended: false,
      completed: [reviewItem({ number: 9, closedAt: '2026-12-02T03:00:00Z' })],
      rest,
    })
    const view = open(cycleReviewApi(body))
    expect(await screen.findByTestId('cycle-review-summary')).toHaveTextContent('완료 1 · 남은 3')
    expect(screen.getByTestId('cycle-tab-rest')).toHaveTextContent('남은 3')
    await view.user.click(screen.getByTestId('cycle-tab-rest'))
    expect(await within(await screen.findByTestId('cycle-issue-1-meta')).findByText('리뷰 중')).toBeInTheDocument()
  })

  test('이슈가 없으면 빈 안내만 — 탭·묶기·링크 없음', async () => {
    open(cycleReviewApi(reviewResponse({ completed: [], rest: [] })))
    expect(await screen.findByText('이 사이클에 이슈가 아직 없습니다.')).toBeInTheDocument()
    expect(screen.getByTestId('cycle-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('cycle-tab-completed')).not.toBeInTheDocument()
    expect(screen.queryByTestId('cycle-groupby-epic')).not.toBeInTheDocument()
    expect(screen.queryByTestId('cycle-open-list')).not.toBeInTheDocument()
  })

  test('탭만 비면 탭 안내', async () => {
    const body = reviewResponse({ completed: [], rest: [reviewItem({ number: 4, status: 'TODO', statusName: '할 일' })] })
    open(cycleReviewApi(body))
    expect(await screen.findByText('이 탭에 이슈가 없습니다.')).toBeInTheDocument()
  })

  test('review 404 — 못 찾음, 목록으로 이동', async () => {
    const view = open(cycleReviewApi(null, 404))
    expect(await screen.findByText('사이클을 찾을 수 없습니다.')).toBeInTheDocument()
    expect(screen.getByTestId('cycle-not-found')).toBeInTheDocument()
    await view.user.click(screen.getByRole('button', { name: '사이클 목록으로' }))
    expect(view.location()).toBe('/projects/WP/cycles')
  })

  test('보던 사이클이 지워져 재조회가 404 면 머리에 옛 이름·배지를 남기지 않는다', async () => {
    // 처음엔 정상 응답, 지워진 뒤 재조회는 404 — 앞에 둔 핸들러가 기본 핸들러보다 먼저 맞는다.
    let gone = false
    const api = cycleReviewApi(endedReview())
    const view = renderScreen(atRoute('/projects/:key/cycles/:cycleId', <CycleDetailPage />), {
      path: `/projects/${KEY}/cycles/7`,
      handlers: [
        http.get('/api/v1/projects/WP/cycles/:id/review', () =>
          gone ? new HttpResponse(null, { status: 404 }) : HttpResponse.json(endedReview()),
        ),
        ...api.handlers,
        ...shellHandlers,
      ],
    })
    await screen.findByTestId('cycle-review-summary')
    expect(screen.getByRole('heading', { name: '스프린트 13' })).toBeInTheDocument()
    // 지워지기 전에는 옛 값이 실제로 보였어야 아래 「없음」 단언이 의미가 있다.
    expect(screen.getByText('완료됨')).toBeInTheDocument()
    await waitFor(() => expect(document.title).toContain('스프린트 13'))
    gone = true
    await act(() => view.queryClient.refetchQueries({ queryKey: ['cycleReview'] }))
    expect(await screen.findByText('사이클을 찾을 수 없습니다.')).toBeInTheDocument()
    expect(screen.queryByText('스프린트 13')).not.toBeInTheDocument()
    expect(screen.queryByText('완료됨')).not.toBeInTheDocument()
    expect(document.title).not.toContain('스프린트 13')
    expect(screen.getByRole('heading', { name: '사이클' })).toBeInTheDocument()
  })

  test('숫자가 아닌 id — 서버를 부르지 않고 못 찾음', async () => {
    const api = cycleReviewApi(endedReview())
    open(api, 'abc')
    expect(await screen.findByText('사이클을 찾을 수 없습니다.')).toBeInTheDocument()
    expect(api.calls.review).toBe(0)
  })

  test('← 단추는 사이클 목록, 이슈 목록 링크는 사이클 필터 주소', async () => {
    const view = open(cycleReviewApi(endedReview()))
    const link = await screen.findByTestId('cycle-open-list')
    expect(link).toHaveAttribute('href', projectIssuesPath('WP', 'view=list&cycle=7'))
    await view.user.click(screen.getByRole('button', { name: '사이클 목록으로 돌아가기' }))
    await waitFor(() => expect(view.location()).toBe('/projects/WP/cycles'))
  })

  test('다시 불러오기만 실패하면 이전 결과를 그대로 두고 작은 안내만 보인다', async () => {
    // 첫 조회는 성공, 그 뒤 배경 재조회는 500 — 화면 전체를 오류로 바꾸지 않는다(리뷰 후속).
    let fail = false
    const api = cycleReviewApi(endedReview())
    const view = renderScreen(atRoute('/projects/:key/cycles/:cycleId', <CycleDetailPage />), {
      path: `/projects/${KEY}/cycles/7`,
      handlers: [
        http.get(`/api/v1/projects/${KEY}/cycles/:id/review`, () =>
          fail ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(endedReview()),
        ),
        ...api.handlers,
        ...shellHandlers,
      ],
    })
    expect(await screen.findByTestId('cycle-review-summary')).toBeInTheDocument()
    fail = true
    await act(() => view.queryClient.refetchQueries({ queryKey: ['cycleReview'] }))
    expect(await screen.findByTestId('cycle-refetch-error', {}, { timeout: 5000 })).toHaveTextContent('최신 결과를 불러오지 못해 이전 결과를 보여 줍니다.')
    expect(screen.getByTestId('cycle-review-summary')).toBeInTheDocument()
    expect(screen.queryByText('사이클 결과를 불러오지 못했습니다.')).not.toBeInTheDocument()
  })

  test('모르는 사이클 상태도 머리 배지가 깨지지 않는다', async () => {
    const body = endedReview()
    const odd = { ...body, cycle: { ...body.cycle, status: 'ARCHIVED' as unknown as typeof body.cycle.status } }
    open(cycleReviewApi(odd))
    expect(await screen.findByText('ARCHIVED')).toBeInTheDocument()
  })

  test('review 500 — 불러오지 못함', async () => {
    open(cycleReviewApi(null, 500))
    expect(await screen.findByText('사이클 결과를 불러오지 못했습니다.')).toBeInTheDocument()
  })
})

// WP-2776 — 말줄임(truncate)으로 잘리는 이슈 제목은 호버로 전체를 읽을 수 있게 title 을 단다.
describe('사이클 상세 — 잘린 제목 툴팁(WP-2776)', () => {
  test('이슈 행 제목에 전체 제목을 title 로 단다', async () => {
    open(cycleReviewApi(endedReview()))
    expect(await screen.findByText('결제 API')).toHaveAttribute('title', '결제 API')
  })
})
