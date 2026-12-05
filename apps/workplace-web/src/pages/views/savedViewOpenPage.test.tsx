// 저장 뷰 여는 화면(/saved-views/:id) 테스트(WP-2319) — 목록에서 뷰를 찾아 실제 주소로 replace 이동한다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import type { AccessibleSavedView } from '../../types/savedView'
import SavedViewOpenPage from './SavedViewOpenPage'

const VIEW: AccessibleSavedView = {
  id: 7,
  name: 'CLA 전체',
  query: 'project=CLA',
  visibility: 'PRIVATE',
  mine: true,
  projectId: null,
  projectKey: null,
  projectName: null,
}

function renderOpen(path: string, handler: ReturnType<typeof http.get>) {
  return renderScreen(
    <Routes>
      <Route path="/saved-views/:id" element={<SavedViewOpenPage />} />
      <Route path="*" element={null} />
    </Routes>,
    { path, handlers: [handler] },
  )
}

describe('SavedViewOpenPage', () => {
  test('모든 이슈 뷰는 /issues?쿼리 로 이동한다', async () => {
    const { location } = renderOpen(
      '/saved-views/7',
      http.get('*/api/v1/me/saved-views/accessible', () => HttpResponse.json([VIEW])),
    )
    await vi.waitFor(() => expect(location()).toBe('/issues?project=CLA'))
    // 사이드바 고정 뷰 링크와 같은 history state — 도착 화면이 이 뷰를 고른 뷰로 잡는다(WP-1022).
    expect(window.history.state?.usr).toEqual({ savedViewId: 7 })
  })

  test('목록에 없으면 「뷰를 찾을 수 없음」과 홈 링크', async () => {
    renderOpen(
      '/saved-views/99',
      http.get('*/api/v1/me/saved-views/accessible', () => HttpResponse.json([VIEW])),
    )
    expect(await screen.findByText('뷰를 찾을 수 없음')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '홈으로' })).toHaveAttribute('href', '/')
  })

  test('목록 500 이면 표준 오류 상태(다시 시도)', async () => {
    renderOpen(
      '/saved-views/7',
      http.get('*/api/v1/me/saved-views/accessible', () => HttpResponse.json({}, { status: 500 })),
    )
    expect(await screen.findByTestId('saved-view-open-error')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
  })
})
