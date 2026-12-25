// 마감일 있는 내 이슈 조회가 쪽 상한 없이 끝까지 이어 받는지 확인한다(WP-3573).
import { QueryClient } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { server } from '@/test/msw/server'

import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { myIssueDuesQueryOptions } from './useMyIssueDues'

const FROM = '2026-12-01T00:00:00'
const TO = '2026-12-31T23:59:59'

/** id 가 start 부터 count 개인 마감 이슈 */
function dueIssues(start: number, count: number) {
  return Array.from({ length: count }, (_, i) => createIssue({ id: start + i, number: start + i, dueDate: '2026-12-25' }))
}

/** 커서(없음 → c1 → c2 …) 순서로 쪽을 돌려주고 받은 요청 파라미터를 모은다. 'fail' 쪽은 500. */
function servePages(pages: (ReturnType<typeof dueIssues> | 'fail')[]) {
  const requests: URLSearchParams[] = []
  server.use(
    http.get('/api/v1/me/issues', ({ request }) => {
      const params = new URL(request.url).searchParams
      requests.push(params)
      const index = Number(params.get('cursor')?.slice(1) ?? 0)
      const page = pages[index]
      if (page === 'fail') return new HttpResponse(null, { status: 500 })
      const next = index + 1 < pages.length ? `c${index + 1}` : null
      return HttpResponse.json(createIssueSearchResponse(page, next))
    }),
  )
  return requests
}

function fetchDues(options?: { openOnly?: boolean }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return client.fetchQuery(myIssueDuesQueryOptions(FROM, TO, options))
}

describe('myIssueDuesQueryOptions', () => {
  it('다음 쪽이 없을 때까지 이어 받는다', async () => {
    const requests = servePages([dueIssues(1, 100), dueIssues(101, 100), dueIssues(201, 50)])

    const dues = await fetchDues()

    expect(dues).toHaveLength(250)
    expect(requests.map((p) => p.get('cursor'))).toEqual([null, 'c1', 'c2'])
    for (const params of requests) {
      expect(params.get('size')).toBe('100')
      expect(params.get('assignee')).toBe('me')
      expect(params.get('dueFrom')).toBe('2026-12-01')
      expect(params.get('dueTo')).toBe('2026-12-31')
      expect(params.has('status')).toBe(false)
      // 받는 사이 이슈가 갱신돼도 쪽에서 빠지지 않게 바뀌지 않는 생성 시각 순으로 받는다.
      expect(params.get('sort')).toBe('createdAt')
      expect(params.get('direction')).toBe('asc')
    }
  })

  it('둘째 쪽이 실패하면 전체가 실패한다', async () => {
    const requests = servePages([dueIssues(1, 100), 'fail'])

    await expect(fetchDues()).rejects.toThrow()
    expect(requests).toHaveLength(2)
  })

  it('쪽 사이에 겹친 이슈는 한 번만 센다', async () => {
    servePages([dueIssues(1, 2), dueIssues(2, 2)])

    const dues = await fetchDues()

    expect(dues.map((d) => d.issueId)).toEqual([3, 2, 1])
  })

  it('생성 시각 순으로 받아도 최근 수정순으로 돌려준다', async () => {
    const issue = (id: number, updatedAt: string) => createIssue({ id, number: id, dueDate: '2026-12-25', updatedAt })
    servePages([[issue(3, '2026-12-01T00:00:00Z'), issue(2, '2026-12-03T00:00:00Z')], [issue(1, '2026-12-02T00:00:00Z')]])

    const dues = await fetchDues()

    expect(dues.map((d) => d.issueId)).toEqual([2, 1, 3])
  })

  it('취소하면 다음 쪽을 요청하지 않는다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const options = myIssueDuesQueryOptions(FROM, TO)
    let requests = 0
    server.use(
      http.get('/api/v1/me/issues', async () => {
        requests += 1
        // 첫 쪽 응답을 기다리는 중에 화면을 떠난 상황.
        if (requests === 1) await client.cancelQueries({ queryKey: options.queryKey })
        return HttpResponse.json(createIssueSearchResponse(dueIssues(requests, 1), requests < 3 ? `c${requests}` : null))
      }),
    )

    await expect(client.fetchQuery(options)).rejects.toThrow()
    // 취소를 무시하면 뒤에서 남은 쪽을 마저 받는다 — 그럴 틈을 준 뒤 센다.
    await new Promise((r) => setTimeout(r, 100))
    expect(requests).toBe(1)
  })

  it('openOnly 면 열린 상태만 요청하고 키가 다르다', async () => {
    const requests = servePages([dueIssues(1, 100), dueIssues(101, 1)])

    await fetchDues({ openOnly: true })

    expect(requests.map((p) => p.get('status'))).toEqual(['TODO,IN_PROGRESS', 'TODO,IN_PROGRESS'])
    const openKey = myIssueDuesQueryOptions(FROM, TO, { openOnly: true }).queryKey
    const baseKey = myIssueDuesQueryOptions(FROM, TO).queryKey
    expect(openKey.at(-1)).toBe('open')
    expect(baseKey).toEqual(['my-issue-dues', '2026-12-01', '2026-12-31'])
    expect(openKey).not.toEqual(baseKey)
  })
})
