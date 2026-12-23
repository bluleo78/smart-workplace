// IssueResultStatus 화면 테스트(WP-1777) — 조건이 바뀐 뒤에만 총계를 요청해 스크린리더용 live region 에 건수를 알린다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { parseFilters } from '@/lib/issueFilters'
import { renderScreen } from '@/test/renderScreen'

import { IssueResultStatus } from './IssueResultStatus'

/** 검색어·정렬·프로젝트를 상태로 바꾸는 작은 감싸개(applyDefaultScope 는 WP-2515 가 그대로 넘긴다) — 실제 페이지가 URL 파라미터로 filters 를 바꾸고 key={projectKey} 로 다시 마운트하는 것을 흉내낸다. */
function Harness({ applyDefaultScope, excludeStatuses }: { applyDefaultScope?: boolean; excludeStatuses?: ('TODO' | 'IN_PROGRESS' | 'DONE' | 'CANCELED')[] } = {}) {
  const [params, setParams] = useState('')
  const [project, setProject] = useState('WP')
  return (
    <>
      <button onClick={() => { setProject('OTHER'); setParams('q=c') }}>프로젝트 전환</button>
      <button onClick={() => setParams('q=a')}>검색 a</button>
      <button onClick={() => setParams('q=b')}>검색 b</button>
      <button onClick={() => setParams('sort=priority&direction=desc')}>정렬</button>
      <button onClick={() => setParams('closedLast=off')}>끝난 이슈 아래로 끔</button>
      <button onClick={() => setParams('status=CANCELED')}>취소만</button>
      <button onClick={() => setParams('q=a&status=TODO,CANCELED')}>할일·취소</button>
      <IssueResultStatus key={project} projectKey={project} filters={parseFilters(new URLSearchParams(params))} applyDefaultScope={applyDefaultScope} excludeStatuses={excludeStatuses} />
    </>
  )
}

/** 프로젝트의 group-counts 를 q 별 건수로 답하는 핸들러('error' 면 500, 없는 q 는 0건). 요청 수는 calls 에 쌓는다. */
function setup(counts: Record<string, number | 'error'>, projectKey = 'WP') {
  const calls: URL[] = []
  const handler = http.get(`*/api/v1/projects/${projectKey}/issues/group-counts`, ({ request }) => {
    const url = new URL(request.url)
    calls.push(url)
    const n = counts[url.searchParams.get('q') ?? '']
    if (n === 'error') return new HttpResponse(null, { status: 500 })
    return HttpResponse.json({ groupBy: 'priority', groups: n ? [{ key: 'HIGH', count: n }] : [] })
  })
  return { calls, handler }
}

/** 「일어나지 않음」을 볼 때 잠깐 기다린다 — 요청·채우기 타이머가 돌 시간을 준다. */
const settle = () => new Promise((r) => setTimeout(r, 50))

const region = () => screen.getByTestId('issue-result-status')

describe('IssueResultStatus', () => {
  // WP-2515: 개인 화면은 기본 범위(끝난 이슈 숨김·에픽 제외)를 쓰지 않으므로 필터를 그대로 보낸다.
  it('applyDefaultScope=false 면 총계 요청에 기본 범위 조건을 붙이지 않는다', async () => {
    const { calls, handler } = setup({ a: 3 })
    const { user } = renderScreen(<Harness applyDefaultScope={false} />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 3건'))
    const p = calls.at(-1)!.searchParams
    expect(p.get('hideInactiveClosed')).toBeNull()
    expect(p.get('excludeEpics')).toBeNull()
  })

  // WP-2515 리뷰: 개인 화면은 취소를 보이지 않으므로 총계에서도 뺀다.
  it('excludeStatuses 가 있으면 필터가 비어도 제외 범주를 뺀 상태 목록으로 센다', async () => {
    const { calls, handler } = setup({ a: 3 })
    const { user } = renderScreen(<Harness applyDefaultScope={false} excludeStatuses={['CANCELED']} />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 3건'))
    expect(calls.at(-1)!.searchParams.get('status')).toBe('TODO,IN_PROGRESS,DONE')
  })

  it('고른 범주에서 제외 범주를 뺀다(할일·취소 → 할일)', async () => {
    const { calls, handler } = setup({ a: 2 })
    const { user } = renderScreen(<Harness applyDefaultScope={false} excludeStatuses={['CANCELED']} />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('할일·취소'))
    await waitFor(() => expect(region().textContent).toBe('이슈 2건'))
    expect(calls.at(-1)!.searchParams.get('status')).toBe('TODO')
  })

  it('고른 범주가 전부 제외 범주면 요청 없이 없음 문구', async () => {
    const { calls, handler } = setup({ '': 9 })
    const { user } = renderScreen(<Harness applyDefaultScope={false} excludeStatuses={['CANCELED']} />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('취소만'))
    await waitFor(() => expect(region().textContent).toBe('조건에 맞는 이슈가 없습니다'))
    expect(calls).toHaveLength(0)
  })

  it('기본값(applyDefaultScope 생략)이면 hideInactiveClosed 를 붙인다', async () => {
    const { calls, handler } = setup({ a: 3 })
    const { user } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 3건'))
    expect(calls.at(-1)!.searchParams.get('hideInactiveClosed')).toBe('true')
    // 기본 범위는 에픽도 뺀다 — 개인 화면(false)은 이 둘 다 보내지 않는다.
    expect(calls.at(-1)!.searchParams.get('excludeEpics')).toBe('true')
  })

  it('첫 진입은 안내하지 않고 총계를 요청하지 않는다', async () => {
    const { calls, handler } = setup({})
    renderScreen(<Harness />, { path: '/projects/WP', handlers: [handler] })
    expect(region().textContent).toBe('')
    expect(region().getAttribute('role')).toBe('status')
    expect(region().getAttribute('aria-live')).toBe('polite')
    await settle()
    expect(calls).toHaveLength(0)
  })

  it('검색어를 바꾸면 새 총계로 「이슈 N건」을 알린다', async () => {
    const { handler } = setup({ a: 3 })
    const { user } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 3건'))
  })

  it('0건이면 없음 문구', async () => {
    const { handler } = setup({ a: 0 })
    const { user } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('조건에 맞는 이슈가 없습니다'))
  })

  it('같은 건수라도 조건이 바뀌면 비웠다가 다시 채운다', async () => {
    const { handler } = setup({ a: 3, b: 3 })
    const { user } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 3건'))
    await user.click(screen.getByText('검색 b'))
    expect(region().textContent).toBe('')
    await waitFor(() => expect(region().textContent).toBe('이슈 3건'))
  })

  /** a(3건)를 알린 상태까지 만든다 — 같은 조건의 재조회(WP-3381) 테스트가 공통으로 쓴다. */
  async function announceA() {
    const counts: Record<string, number | 'error'> = { a: 3, b: 1 }
    const { calls, handler } = setup(counts)
    const { user, queryClient } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 3건'))
    expect(region().getAttribute('aria-live')).toBe('polite')
    /** 이슈가 바뀌었을 때처럼 총계를 무효화하고 재요청이 끝날 때까지 기다린다. */
    const refetch = async () => {
      const before = calls.length
      await queryClient.invalidateQueries({ queryKey: ['issues', 'search', 'WP'] })
      await waitFor(() => expect(calls.length).toBeGreaterThan(before))
      await settle()
    }
    return { counts, user, refetch }
  }

  // WP-3381: 상태를 바꿔 건수가 달라지면 문구는 맞추되, 편집 중 불쑥 읽히지 않게 그 갱신만 off 로 한다.
  it('같은 조건에서 건수가 달라지면 문구만 조용히 맞춘다', async () => {
    const { counts, refetch } = await announceA()
    // 문구가 바뀌는 순간의 aria-live 를 기록한다 — 나중에 off 가 되면 낭독기는 이미 읽은 뒤다.
    const liveOnChange: (string | null)[] = []
    const observer = new MutationObserver(() => liveOnChange.push(region().getAttribute('aria-live')))
    observer.observe(region(), { childList: true, characterData: true, subtree: true })
    counts.a = 0
    await refetch()
    await waitFor(() => expect(region().textContent).toBe('조건에 맞는 이슈가 없습니다'))
    expect(region().getAttribute('aria-live')).toBe('off')
    expect(liveOnChange).toEqual(['off'])
    observer.disconnect()
  })

  it('조용히 맞춘 뒤 조건을 바꾸면 다시 읽는다', async () => {
    const { counts, user, refetch } = await announceA()
    counts.a = 2
    await refetch()
    await waitFor(() => expect(region().textContent).toBe('이슈 2건'))
    await user.click(screen.getByText('검색 b'))
    expect(region().textContent).toBe('')
    expect(region().getAttribute('aria-live')).toBe('polite')
    await waitFor(() => expect(region().textContent).toBe('이슈 1건'))
    expect(region().getAttribute('aria-live')).toBe('polite')
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 2건'))
    expect(region().getAttribute('aria-live')).toBe('polite')
  })

  // 다른 조건이 채워지기 전에 돌아와도 「조건 바뀜」이다 — 옛 문구가 off 인 채 되살아나면 안 된다.
  it('다른 조건이 채워지기 전에 돌아와도 polite 로 다시 읽는다', async () => {
    const { counts, user, refetch } = await announceA()
    counts.a = 2
    await refetch()
    await waitFor(() => expect(region().getAttribute('aria-live')).toBe('off'))
    counts.b = 'error'
    await user.click(screen.getByText('검색 b'))
    await settle()
    expect(region().textContent).toBe('')
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 2건'))
    expect(region().getAttribute('aria-live')).toBe('polite')
  })

  it('건수가 그대로면 낭독 설정도 그대로다', async () => {
    const { refetch } = await announceA()
    await refetch()
    expect(region().textContent).toBe('이슈 3건')
    expect(region().getAttribute('aria-live')).toBe('polite')
  })

  it('다시 받기에 실패하면 직전 문구를 둔다', async () => {
    const { counts, refetch } = await announceA()
    counts.a = 'error'
    await refetch()
    expect(region().textContent).toBe('이슈 3건')
    expect(region().getAttribute('aria-live')).toBe('polite')
  })

  it('정렬만 바꾸면 안내하지 않는다', async () => {
    const { calls, handler } = setup({ '': 5 })
    const { user } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('정렬'))
    await settle()
    expect(region().textContent).toBe('')
    expect(calls).toHaveLength(0)
  })

  // WP-2103: 「끝난 이슈 아래로」도 순서만 바꾸므로 건수 안내·총계 요청 조건이 아니다.
  it('끝난 이슈 아래로만 끄면 안내하지 않는다', async () => {
    const { calls, handler } = setup({ '': 5 })
    const { user } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('끝난 이슈 아래로 끔'))
    await settle()
    expect(region().textContent).toBe('')
    expect(calls).toHaveLength(0)
  })

  it('총계 요청 실패면 비운다', async () => {
    const { calls, handler } = setup({ a: 'error' })
    const { user } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [handler] })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(1))
    await settle()
    expect(region().textContent).toBe('')
  })

  it('프로젝트를 바꾸면 새 프로젝트 첫 진입으로 보고 안내·요청하지 않는다', async () => {
    const wp = setup({ a: 3 })
    const other = setup({ c: 7, d: 2 }, 'OTHER')
    const { user } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [wp.handler, other.handler] })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 3건'))
    await user.click(screen.getByText('프로젝트 전환'))
    expect(region().textContent).toBe('')
    await settle()
    expect(region().textContent).toBe('')
    expect(other.calls).toHaveLength(0)
  })

  it('프로젝트를 바꾼 뒤 그 프로젝트에서 조건을 바꾸면 정상 안내한다', async () => {
    const wp = setup({ a: 3 })
    const other = setup({ c: 7, b: 2 }, 'OTHER')
    const { user } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [wp.handler, other.handler] })
    await user.click(screen.getByText('프로젝트 전환'))
    await user.click(screen.getByText('검색 b'))
    await waitFor(() => expect(region().textContent).toBe('이슈 2건'))
    expect(other.calls.length).toBeGreaterThanOrEqual(1)
  })
  it('예전에 본 조건으로 돌아오면 캐시의 옛 건수가 아니라 새로 받은 건수를 알린다', async () => {
    const counts: Record<string, number | 'error'> = { a: 3, b: 1 }
    const wp = setup(counts)
    const { user, queryClient } = renderScreen(<Harness />, { path: '/projects/WP', handlers: [wp.handler] })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 3건'))
    await user.click(screen.getByText('검색 b'))
    await waitFor(() => expect(region().textContent).toBe('이슈 1건'))
    // 그 사이 다른 사람이 이슈를 더해 a 의 건수가 바뀌었고, 캐시는 오래돼(staleTime 지남) 돌아오면 다시 받는다 — 다시 받지는 않고 오래됨만 표시한다.
    counts.a = 5
    await queryClient.invalidateQueries({ queryKey: ['issues', 'search', 'WP'], refetchType: 'none' })
    await user.click(screen.getByText('검색 a'))
    await waitFor(() => expect(region().textContent).toBe('이슈 5건'))
  })
})
