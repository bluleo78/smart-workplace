// 행 메뉴 담당 변경의 빈 diff 가드(WP-2642 반려 후속) — 실제 replaceAssignees 경로를 모바일 시트로 구동한다.
// 이미 담당인 AI 에게 「AI에게 맡기기」를 하면 바뀐 게 없어 PATCH 도 성공 토스트도 없어야 한다.
// UI 는 위임된 이슈에서 이 항목을 숨기므로(rowMenuItems.ai), 가드가 막는 경로(항목이 보였을 때)를 만들려고 항목 판정만 켠다.
// 모바일 뷰포트는 파일당 하나라 별도 파일이다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import { MOBILE_VIEWPORT, mockViewport } from '@/test/viewport'

import { createIssue, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { makeTaskType, systemTypes } from '../../../../e2e/factories/issueType.factory'
import { createAgentMember, createMember } from '../../../../e2e/factories/project.factory'
import { useIssueRowActions } from './useIssueRowActions'

mockViewport(MOBILE_VIEWPORT)

// 위임 여부와 무관하게 「AI에게 맡기기」 항목을 보인다.
vi.mock('../../../lib/issueRowMenu', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../../lib/issueRowMenu')>()
  return { ...orig, rowMenuItems: (ctx: Parameters<typeof orig.rowMenuItems>[0]) => ({ ...orig.rowMenuItems(ctx), ai: ctx.agents.length > 0 }) }
})

const BOT = createAgentMember({ userId: 99, name: '트리스타나' })
const ME = createMember({ userId: 1, name: '테스트 사용자', username: 'testuser', role: 'MEMBER' })
const ISSUE = createIssue({
  id: 1, number: 7, projectKey: 'WP', title: '로그인 세션 만료 처리', type: makeTaskType(),
  assignees: [{ id: 99, username: BOT.username, name: BOT.name, kind: 'AGENT' }],
})

function Harness() {
  const { openMenu, sheets } = useIssueRowActions({ projectKey: 'WP', canEdit: true, statuses: [] })
  return (
    <>
      <button onClick={() => openMenu(ISSUE)}>열기</button>
      {sheets}
    </>
  )
}

describe('useIssueRowActions — 빈 diff', () => {
  test('이미 담당인 AI 에게 맡기기는 PATCH 도 성공 토스트도 없다', async () => {
    const patches: unknown[] = []
    const { user } = renderScreen(<Harness />, {
      handlers: [
        http.get('/api/v1/projects/WP/issues', () => HttpResponse.json(createIssueSearchResponse([], null))),
        http.get('/api/v1/projects/WP/types', () => HttpResponse.json(systemTypes())),
        http.get('/api/v1/projects/WP/members', () => HttpResponse.json([ME, BOT])),
        http.patch('/api/v1/projects/WP/issues/7/assignees', async ({ request }) => {
          patches.push(await request.json())
          return HttpResponse.json([])
        }),
      ],
    })
    await user.click(screen.getByRole('button', { name: '열기' }))
    await user.click(await screen.findByText('AI에게 맡기기'))
    // 요청이 나갔다면 비동기로 도착한다 — 잠시 기다린 뒤 없음을 본다(부재 확인이라 고정 대기).
    await new Promise((r) => setTimeout(r, 150))
    expect(patches).toEqual([])
    expect(screen.queryByText('트리스타나에게 맡겼습니다')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('AI에게 맡기기')).not.toBeInTheDocument())
  })
})
