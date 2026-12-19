// 프로젝트 접근 불가 화면(WP-480) — 화면 테스트(WP-980, WP-1002 에서 해당 화면만 띄우게 바꿈).
// 비멤버가 URL 로 설정·사이클·타임라인을 열어 API 가 403 이면 빈 관리 화면 대신 안내를 보이는지는 API 오류 → 화면 분기라
// 브라우저 없이 판정되므로 e2e/pages/projects/project-unavailable.spec.ts 에서 옮겼다(그 spec 은 모두 옮겨 지웠다).
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { expect, test } from 'vitest'

import CycleDetailPage from '@/pages/projects/cycles/CycleDetailPage'
import CyclesPage from '@/pages/projects/CyclesPage'
import ProjectSettingsPage from '@/pages/projects/ProjectSettingsPage'
import TimelinePage from '@/pages/projects/timeline/TimelinePage'
import VersionDetailPage from '@/pages/projects/versions/VersionDetailPage'
import { InProjectTabs } from '@/test/kits/projects/projectTabs'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'

const KEY = 'SEC'

// 설정·사이클·버전 상세도 프로젝트 조회가 500 이면 같은 실패 안내 — 없음·권한 없음으로 단정하지 않는다(WP-3049)
test.each(['settings', 'cycles/c1', 'versions/v1'])('프로젝트 조회가 500 이면 /projects/SEC/%s 는 「불러오지 못했습니다」+ 다시 시도를 보인다(WP-3049)', async (path) => {
  renderScreen(
    <Routes>
      <Route path="/projects/:key/settings" element={<ProjectSettingsPage />} />
      <Route path="/projects/:key/cycles/:cycleId" element={<CycleDetailPage />} />
      <Route path="/projects/:key/versions/:versionId" element={<VersionDetailPage />} />
    </Routes>,
    {
      path: `/projects/${KEY}/${path}`,
      handlers: [
        http.all(`/api/v1/projects/${KEY}`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })),
        http.all(`/api/v1/projects/${KEY}/*`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })),
        ...shellHandlers,
      ],
    },
  )
  const error = await screen.findByTestId('project-load-error')
  expect(error).toHaveTextContent('프로젝트를 불러오지 못했습니다')
  expect(within(error).getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
  expect(screen.queryByText('요청한 프로젝트가 존재하지 않거나 접근 권한이 없습니다.')).not.toBeInTheDocument()
})

// 다시 시도는 프로젝트 조회만이 아니라 같이 실패한 화면의 다른 조회(구성원·사이클 유형·버전 등)도 다시 부른다(WP-3049)
test.each([
  ['settings', /\/members$/],
  // 사이클 리뷰 조회는 자체 재시도가 있어 요청 수가 저절로 는다 — 재시도 없는 유형 조회로 본다
  ['cycles/1', /\/types$/],
  ['versions/1', /\/versions$/],
] as const)('/projects/SEC/%s 의 다시 시도는 함께 실패한 다른 조회도 다시 부른다(WP-3049)', async (path, related) => {
  // 하위 조회 경로별 요청 수 — 다시 시도 뒤 늘었는지 본다
  const hits: string[] = []
  renderScreen(
    <Routes>
      <Route path="/projects/:key/settings" element={<ProjectSettingsPage />} />
      <Route path="/projects/:key/cycles/:cycleId" element={<CycleDetailPage />} />
      <Route path="/projects/:key/versions/:versionId" element={<VersionDetailPage />} />
    </Routes>,
    {
      path: `/projects/${KEY}/${path}`,
      handlers: [
        http.all(`/api/v1/projects/${KEY}`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })),
        http.all(`/api/v1/projects/${KEY}/*`, ({ request }) => {
          hits.push(new URL(request.url).pathname)
          return HttpResponse.json({ message: '서버 오류' }, { status: 500 })
        }),
        ...shellHandlers,
      ],
    },
  )
  const error = await screen.findByTestId('project-load-error')
  // 첫 실패가 모두 끝나 다시 시도가 잠기지 않을 때까지 기다린다 — 잠금은 함께 실패한 조회의 부르는 중도 본다
  const retry = within(error).getByRole('button', { name: /다시 시도/ })
  await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'))
  const before = hits.filter((p) => related.test(p)).length
  expect(before).toBeGreaterThan(0)
  fireEvent.click(retry)
  await waitFor(() => expect(hits.filter((p) => related.test(p)).length).toBeGreaterThan(before))
})

test.each(['settings', 'cycles', 'timeline'])('비멤버가 /projects/SEC/%s 를 열면 접근 불가 안내를 보인다', async (path) => {
  // 설정·사이클·타임라인 화면만 띄운다(App 의 같은 라우트).
  // 프로젝트와 그 하위 API 는 모두 403(비멤버) — 기본 셸 핸들러(빈 목록)보다 먼저 잡는다.
  renderScreen(
    <Routes>
      <Route path="/projects/:key/settings" element={<ProjectSettingsPage />} />
      <Route path="/projects/:key/cycles" element={<InProjectTabs><CyclesPage /></InProjectTabs>} />
      <Route path="/projects/:key/timeline" element={<InProjectTabs><TimelinePage /></InProjectTabs>} />
    </Routes>,
    {
      path: `/projects/${KEY}/${path}`,
      handlers: [
        http.all(`/api/v1/projects/${KEY}`, () => HttpResponse.json({ message: '프로젝트 멤버가 아닙니다' }, { status: 403 })),
        http.all(`/api/v1/projects/${KEY}/*`, () => HttpResponse.json({ message: '프로젝트 멤버가 아닙니다' }, { status: 403 })),
        ...shellHandlers,
      ],
    },
  )
  expect(await screen.findByRole('heading', { level: 1, name: '프로젝트를 불러올 수 없습니다' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '프로젝트 목록으로' })).toBeInTheDocument()
  expect(screen.queryByTestId('project-delete')).not.toBeInTheDocument()
  expect(screen.queryByTestId('member-add-trigger')).not.toBeInTheDocument()
  expect(screen.queryByText('아직 사이클이 없습니다')).not.toBeInTheDocument()
})
