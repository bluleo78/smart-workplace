// WP-3011 — lg 미만 작업 화면(AI 위임 작업·내 작업)의 보이는 h1 은 본문 제목 하나다.
// 모듈 바(ResponsiveModuleLayout 의 「작업」)가 h1 이면 본문 제목과 겹쳐 h1 이 둘이 되던 것을, 본문이 등록 훅을 불러 span 으로 내리게 했다.
// 본문 제목이 없는 화면은 모듈 바가 그대로 h1 이다. 뷰포트는 파일당 하나라 모바일 전용 파일로 둔다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { ResponsiveModuleLayout } from '@/components/mobile/ResponsiveModuleLayout'
import { renderMobileModule } from '@/test/kits/mobile/mobileScreen'
import { mockViewport } from '@/test/viewport'

import { createAiTaskCounts } from '../../../e2e/factories/agentWork.factory'
import { createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import AiDelegatedTasksPage from './AiDelegatedTasksPage'
import MyTasksPage from './MyTasksPage'

// 파일 맨 위에서 한 번 — 첫 렌더 전에 모바일 뷰포트로 맞춘다.
mockViewport()

/** AI 위임 작업의 목록·건수 빈 응답. 내 작업이 읽는 조회(/me/issues·구독·내 차례)는 앱 셸 기본 응답이 준다. */
const handlers = [
  http.get('/api/v1/me/ai-tasks', () => HttpResponse.json(createIssueSearchResponse([]))),
  http.get('/api/v1/me/ai-tasks/counts', () => HttpResponse.json(createAiTaskCounts({}))),
]

function renderTasksModule(path: string) {
  return renderMobileModule(
    <ResponsiveModuleLayout sidebar={<nav aria-label="테스트 사이드바" />} widthKey="test" rootPath="/me" title="작업" />,
    [
      ['/me/ai-tasks', <AiDelegatedTasksPage />],
      ['/me/tasks/:tab', <MyTasksPage />],
      ['/me/other', <p>다른</p>],
    ],
    { path, handlers },
  )
}

describe('작업 화면 모바일 제목 — 보이는 h1 하나 (WP-3011)', () => {
  test.each([
    ['AI 위임 작업', '/me/ai-tasks'],
    ['내 작업', '/me/tasks/assigned'],
  ])('%s — 보이는 h1 은 본문 제목 하나', async (name, path) => {
    renderTasksModule(path)
    await screen.findByRole('heading', { level: 1, name })
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    // 모듈 바 「작업」은 글로 남되 h1 이 아니다(span) — h1 이 본문 하나뿐이라는 위 단언과 함께 본다
    expect(screen.getByText('작업')).toBeTruthy()
  })

  test('본문 제목이 없는 화면은 모듈 바가 h1', async () => {
    renderTasksModule('/me/other')
    expect(await screen.findByRole('heading', { level: 1, name: '작업' })).toBeTruthy()
  })
})
