// 이슈 상세 불러오기 실패 안내(WP-3048) — 5xx 는 불러오기 실패 안내 + 다시 시도, 404·403 만 「찾을 수 없음」 카드(다시 시도 없음).
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { renderIssueDetailScreen } from '@/test/kits/projects/issueDetailScreen'
import { issueDetailHandlers } from '@/test/kits/projects/issueDetailStubs'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'

const KEY = 'WP'
const NUMBER = 7
const DETAIL_URL = `/api/v1/projects/${KEY}/issues/${NUMBER}`
const detail = createIssueDetail({ summary: createIssue({ projectKey: KEY, id: 700, number: NUMBER, title: '불러올 이슈' }) })
const failWith = (status: number) => HttpResponse.json({ code: 'X', message: 'x' }, { status })

/** 이슈 상세 GET 만 바꾸고 나머지는 기본 핸들러를 쓴다 — 테스트 핸들러가 먼저라 우선한다. */
function renderWith(detailGet: ReturnType<typeof http.get>) {
  return renderIssueDetailScreen(`/projects/${KEY}/issues/${NUMBER}`, {
    handlers: [detailGet, ...issueDetailHandlers({ key: KEY, number: NUMBER, detail })],
  })
}

describe('이슈 상세 불러오기 실패 (WP-3048)', () => {
  test('500 이면 「이슈를 불러오지 못했습니다」와 다시 시도를 보인다', async () => {
    renderWith(http.get(DETAIL_URL, () => failWith(500)))

    expect(await screen.findByRole('heading', { level: 1, name: '이슈를 불러오지 못했습니다' }, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
  })

  test.each([404, 403])('%i 은 「이슈를 찾을 수 없습니다」 — 다시 시도 없음', async (status) => {
    renderWith(http.get(DETAIL_URL, () => failWith(status)))

    expect(await screen.findByText('이슈를 찾을 수 없습니다', {}, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()
  })

  test('다시 부르는 동안 안내·초점이 남고, 받으면 이슈가 보인다', async () => {
    let calls = 0
    const second = gate()
    const { user } = renderWith(
      http.get(DETAIL_URL, async () => {
        calls += 1
        if (calls === 1) return failWith(500)
        // 두 번째 요청은 붙잡아 다시 부르는 중(pending)의 화면을 본 뒤 다음 핸들러(정상 상세)로 넘긴다.
        await second.promise
      }),
    )
    await screen.findByTestId('issue-detail-load-error', {}, { timeout: SCREEN_LOAD_TIMEOUT })

    await clickRetryAndExpectErrorKept(user, 'issue-detail-load-error', () => calls)
    second.release()

    expect(await screen.findByTestId('issue-title-heading')).toHaveTextContent('불러올 이슈')
  })
})
