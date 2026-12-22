// 첫 주소가 /projects 일 때 앱 셸 첫 커밋 뒤 프로젝트 목록을 한 번만 미리 요청하는지(WP-3204).
import { waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { lazy, Suspense } from 'react'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'

import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { AppLayout } from '@/components/layout/AppLayout'
import { resetInitialProjectsPrefetchForTest } from '@/hooks/initialProjectsPrefetch'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'

// 끝나지 않는 lazy 페이지 — 페이지 청크가 걸린 상태에서 셸 훅만 본다.
const Never = lazy(() => new Promise<never>(() => {}))

function shell(Page: React.ComponentType) {
  return (
    <DriveUploadProvider>
      <Suspense fallback={<div>outer-fallback</div>}>
        <Routes>
          <Route element={<AppLayout />}>
            <Route path="*" element={<Page />} />
          </Route>
        </Routes>
      </Suspense>
    </DriveUploadProvider>
  )
}

/** 프로젝트 목록 요청 수를 세는 핸들러 — 빈 페이지로 답한다. */
function projectsApi() {
  const counts = { list: 0 }
  const handlers = [
    http.get('/api/v1/projects', () => {
      counts.list += 1
      return HttpResponse.json({ content: [], totalElements: 0, totalPages: 1, number: 0, size: 100, last: true })
    }),
  ]
  return { counts, handlers }
}

describe('프로젝트 목록 첫 진입 셸 미리 요청 (WP-3204)', () => {
  beforeEach(() => {
    resetInitialProjectsPrefetchForTest()
    sessionStorage.clear()
  })

  it('appLayout_prefetchesProjectsOnceOnProjectsPath', async () => {
    const { counts, handlers } = projectsApi()
    renderScreen(shell(Never), { path: '/projects', handlers: [...handlers, ...shellHandlers] })
    await waitFor(() => expect(counts.list).toBe(1))
    await new Promise(r => setTimeout(r, 100))
    expect(counts.list).toBe(1)
  })

  it('appLayout_doesNotPrefetchProjectsOnOtherPath', async () => {
    const { counts, handlers } = projectsApi()
    renderScreen(shell(Never), { path: '/projects/WP', handlers: [...handlers, ...shellHandlers] })
    await new Promise(r => setTimeout(r, 200))
    expect(counts.list).toBe(0)
  })
})
