// WP-3062 — 모바일 이슈 상세의 보이는 h1 은 본문 제목(또는 오류 제목) 하나다. 뷰포트는 파일당 하나라 모바일 전용 파일로 둔다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { ResponsiveModuleLayout } from '@/components/mobile/ResponsiveModuleLayout'
import { renderMobileModule } from '@/test/kits/mobile/mobileScreen'
import { issueDetailHandlers } from '@/test/kits/projects/issueDetailStubs'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { mockViewport } from '@/test/viewport'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import IssueDetailPage from './IssueDetailPage'

// 파일 맨 위에서 한 번 — 첫 렌더 전에 모바일 뷰포트로 맞춘다.
mockViewport()

/** 모듈 레이아웃(상세 바 포함) 아래에 이슈 상세를 띄운다. */
function renderIssueDetail(handlers: ReturnType<typeof issueDetailHandlers>) {
  return renderMobileModule(
    <ResponsiveModuleLayout sidebar={<nav aria-label="테스트 사이드바" />} widthKey="test" rootPath="/projects" title="프로젝트" />,
    [['/projects/:key/issues/:number', <IssueDetailPage />]],
    { path: '/projects/WP/issues/1', handlers },
  )
}

describe('이슈 상세 모바일 제목 — 보이는 h1 하나 (WP-3062)', () => {
  test('이슈 상세 모바일 — 보이는 h1 은 본문 제목 하나', async () => {
    const detail = createIssueDetail({ summary: createIssue({ projectKey: 'WP', number: 1, title: '모바일 제목 이슈' }) })
    renderIssueDetail(issueDetailHandlers({ key: 'WP', number: 1, detail }))
    await screen.findByRole('heading', { level: 1, name: '모바일 제목 이슈' }, { timeout: SCREEN_LOAD_TIMEOUT })
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    // 상세 바의 이슈 키는 글로 남되 h1 이 아니다(span) — 위 h1 하나 단언과 함께 본다
    expect(screen.getByTestId('mobile-back-title').tagName).toBe('SPAN')
  })

  test('이슈를 불러오지 못하면 이슈 키 바가 h1 로 남지 않고 오류 제목 하나', async () => {
    renderIssueDetail(
      issueDetailHandlers({
        key: 'WP',
        number: 1,
        // 상세 조회만 500 — 먼저 등록돼 기본 상세 응답보다 우선한다
        extra: [http.get('/api/v1/projects/WP/issues/1', () => new HttpResponse(null, { status: 500 }))],
      }),
    )
    await screen.findByRole('heading', { level: 1, name: '이슈를 불러오지 못했습니다' }, { timeout: SCREEN_LOAD_TIMEOUT })
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })
})
