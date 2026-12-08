// 모바일 사이클 상세(WP-2504) — 헤더가 meta 를 그리지 않아 상태 배지를 본문 기간 줄 위에 보이고,
// 행의 메타(완료일·담당자)는 제목 아래 둘째 줄로 접힌다. 뷰포트는 파일 하나에 하나라 데스크톱 판정과 나눴다.
import { screen, within } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import CycleDetailPage from '@/pages/projects/cycles/CycleDetailPage'
import { atRoute } from '@/test/kits/projects/atRoute'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { cycleReviewApi, KEY, reviewItem, reviewResponse } from '@/test/msw/cycleReviewHandlers'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { createCycle } from '../../../../e2e/factories/cycle.factory'

mockViewport()

describe('모바일 사이클 상세', () => {
  const body = reviewResponse({
    cycle: createCycle({ id: 7, name: '스프린트 13', status: 'COMPLETED', startDate: '2026-11-17', endDate: '2026-11-30' }),
    completed: [
      reviewItem({
        number: 1,
        title: '결제 API',
        closedAt: '2026-11-20T03:00:00Z',
        assignees: [{ id: 2, username: 'kim', name: '김개발', kind: 'HUMAN' }],
      }),
    ],
  })

  function open() {
    renderScreen(atRoute('/projects/:key/cycles/:cycleId', <CycleDetailPage />), {
      path: `/projects/${KEY}/cycles/7`,
      handlers: [...cycleReviewApi(body).handlers, ...shellHandlers],
    })
  }

  test('상태 배지가 기간 줄 위에 보인다', async () => {
    open()
    const badge = await screen.findByTestId('cycle-status-mobile')
    expect(within(badge).getByText('완료됨')).toBeInTheDocument()
    expect(badge.compareDocumentPosition(screen.getByTestId('cycle-period')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('행은 두 줄 — 첫 줄 아이콘·키·제목, 둘째 줄 메타(완료일·담당자)', async () => {
    open()
    const meta = await screen.findByTestId('cycle-issue-1-meta')
    const title = screen.getByText('결제 API')
    expect(title).toHaveClass('truncate')
    expect(title).not.toHaveClass('basis-full')
    expect(meta).toHaveClass('basis-full')
    expect(title).not.toBe(meta)
    expect(meta).toHaveTextContent('11월 20일 완료')
    expect(meta).toHaveTextContent('김개발')
  })
})
