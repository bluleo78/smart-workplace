// 이슈 목록의 MR 상태 필터·열(WP-2342) — 필터 칩에서 고르면 목록 요청의 mrState 파라미터와 URL 에 실리고,
// 주소로 곧바로 들어와도 첫 요청부터 실리며, 열 고르기에서 「MR 상태」를 켜면 행에 대표 상태 배지가 보인다.
// 파싱·직렬화·셀 표기 단위 규칙은 lib/issueFilters.test.ts·api/issues.test.ts·issueListColumnDefs.test.tsx 가 맡고,
// 여기서는 MSW 로 api → 훅 → 화면을 지난다(화면 하나라 파일 하나에 모은다).
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { renderProjectScreen } from '@/test/kits/projects/projectDetailScreen'
import { projectScreen } from '@/test/kits/projects/projectScreens'
import { openQuickFacet } from '@/test/kits/projects/quickFilter'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import type { IssueResponse } from '@/types/issue'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { systemTypes } from '../../../e2e/factories/issueType.factory'
import { createMember } from '../../../e2e/factories/project.factory'

const KEY = 'WP'
const BASE = `/api/v1/projects/${KEY}`
const MEMBERS = [createMember({ userId: 1, username: 'testuser', name: '테스트 사용자', role: 'OWNER' })]

/** 이슈 한 건짜리 목록을 연다 — query 는 `group=none` 뒤에 붙는 주소 조각(예: `&mrState=MERGED`). */
async function openList(issue: Partial<IssueResponse> = {}, query = '') {
  const screenApi = projectScreen(KEY, {
    search: () => [createIssue({ id: 1, number: 1, title: '결제 모듈 개편', ...issue })],
  })
  const view = renderProjectScreen(`/projects/${KEY}?group=none${query}`, {
    handlers: [
      http.get(`${BASE}/components`, () => HttpResponse.json([])),
      http.get(`${BASE}/members`, () => HttpResponse.json(MEMBERS)),
      http.get(`${BASE}/types`, () => HttpResponse.json(systemTypes())),
      ...screenApi.handlers,
    ],
  })
  await screen.findByTestId('issue-row-1', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  // 응답이 그려질 틈을 준다.
  await new Promise((r) => setTimeout(r, 0))
  /** 에픽 패널 조회(type=…)를 뺀 이슈 목록 검색. */
  const searches = () => screenApi.searches.filter((u) => !u.searchParams.has('type'))
  return { ...view, searches }
}

describe('이슈 목록 — MR 상태 (WP-2342)', () => {
  // 필터: 「더 보기」의 「MR 상태」 → 「머지됨」 → 요청 mrState=MERGED·URL·걸린 칩. 「MR 없음」은 NONE.
  test('필터에서 머지됨을 고르면 mrState=MERGED 가 요청과 주소에 실리고, MR 없음은 NONE 이다', async () => {
    const { user, location, searches } = await openList()
    expect(searches().at(-1)?.searchParams.has('mrState')).toBe(false)

    await openQuickFacet(user, 'mrState')
    expect(await screen.findByTestId('facet-value-mrState-MERGED')).toHaveTextContent(/^머지됨$/)
    expect(screen.getByTestId('facet-value-mrState-NONE')).toHaveTextContent(/^MR 없음$/)
    await user.click(screen.getByTestId('facet-value-mrState-MERGED'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(location()).toMatch(/mrState=MERGED/))
    await waitFor(() => expect(searches().at(-1)?.searchParams.get('mrState')).toBe('MERGED'))
    expect(screen.getByTestId('quick-filter-mrState')).toHaveAttribute('data-active', 'true')

    // 「MR 없음」을 더하면 OR 목록, 칩 × 로 풀면 파라미터가 빠진다.
    await user.click(screen.getByTestId('quick-filter-mrState-trigger'))
    await user.click(await screen.findByTestId('facet-value-mrState-NONE'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(searches().at(-1)?.searchParams.get('mrState')).toBe('MERGED,NONE'))
    await user.click(screen.getByTestId('quick-filter-mrState-remove'))
    // 푼 조건은 처음 목록(필터 없음)의 캐시로 돌아가므로 새 요청 없이 주소만 비는 것을 본다.
    await waitFor(() => expect(location()).not.toMatch(/mrState=/))
    await waitFor(() => expect(screen.queryByTestId('quick-filter-mrState')).not.toBeInTheDocument())
  })

  // 새로고침과 같다 — 주소의 필터가 첫 목록 요청부터 실린다(모르는 토큰은 버려진다).
  test('주소에 mrState 필터가 있으면 첫 목록 요청부터 알려진 토큰만 실린다', async () => {
    const { searches } = await openList({}, '&mrState=MERGED,LOCKED')
    expect(searches()[0]?.searchParams.get('mrState')).toBe('MERGED')
  })

  // 열: 기본 열이 아니라 켜야 생기고, 필터를 걸어도 자동으로 켜지지 않는다. 대표 상태 + 나머지 MR 수.
  test('열 고르기에서 「MR 상태」를 켜면 행에 대표 상태와 +N 이 보인다', async () => {
    const { user } = await openList({ mrState: 'OPENED', mrExtra: 2 }, '&mrState=OPENED')
    expect(screen.queryByTestId('issue-row-1-mrState')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('issue-column-picker'))
    await user.click(await screen.findByTestId('issue-column-option-mrState'))
    await user.keyboard('{Escape}')
    const cell = await screen.findByTestId('issue-row-1-mrState')
    expect(cell).toHaveTextContent('열림 +2')
    expect(screen.getByRole('columnheader', { name: 'MR 상태' })).toBeInTheDocument()
  })

  // 열 구성은 주소 cols 로도 켠다(저장된 보기가 필터와 열을 같은 주소에 담는다).
  test('주소 cols=mrState 로 열이 켜지고 필터 파라미터와 함께 실린다', async () => {
    const { searches } = await openList({ mrState: 'MERGED' }, '&mrState=MERGED&cols=mrState')
    expect(await screen.findByTestId('issue-row-1-mrState')).toHaveTextContent(/^머지됨$/)
    expect(searches()[0]?.searchParams.get('mrState')).toBe('MERGED')
  })

  test('MR 가 없는 이슈의 칸은 「—」이다', async () => {
    const { user } = await openList()
    await user.click(screen.getByTestId('issue-column-picker'))
    await user.click(await screen.findByTestId('issue-column-option-mrState'))
    await user.keyboard('{Escape}')
    expect(await screen.findByTestId('issue-row-1-mrState')).toHaveTextContent(/^—$/)
  })
})
