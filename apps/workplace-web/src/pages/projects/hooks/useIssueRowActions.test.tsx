// 이슈 행 동작 훅 — 삭제 확인 창이 닫히는 동안(데스크톱 행 메뉴, WP-3487)과 담당 변경의 빈 diff 가드(모바일 시트, WP-2642).
import type { QueryClient } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { expectClosingWith, keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import { MOBILE_VIEWPORT, mockResizableViewport } from '@/test/viewport'

import { createIssue, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { makeEpicType, makeTaskType, systemTypes } from '../../../../e2e/factories/issueType.factory'
import { createAgentMember, createMember } from '../../../../e2e/factories/project.factory'
import type { IssueResponse } from '../../../types/issue'
import type { MemberResponse } from '../../../types/project'
import { useIssueRowActions } from './useIssueRowActions'

const DESKTOP_WIDTH = 1280
const viewport = mockResizableViewport({ width: DESKTOP_WIDTH, height: 800, pointer: 'fine' })

// 「빈 diff」 테스트에서만 켠다 — 위임 여부와 무관하게 「AI에게 맡기기」 항목을 보인다.
const menu = vi.hoisted(() => ({ forceAi: false }))
vi.mock('../../../lib/issueRowMenu', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../../lib/issueRowMenu')>()
  return {
    ...orig,
    rowMenuItems: (ctx: Parameters<typeof orig.rowMenuItems>[0]) => {
      const items = orig.rowMenuItems(ctx)
      return menu.forceAi ? { ...items, ai: ctx.agents.length > 0 } : items
    },
  }
})

const SEARCH_KEY = ['issues', 'search', 'WP', {}, 50]
const ME = createMember({ userId: 1, name: '테스트 사용자', username: 'testuser', role: 'OWNER' })
const TASK = createIssue({ id: 1, number: 7, title: '로그인 세션 만료 처리', type: makeTaskType(), childCount: 2 })
const OTHER = createIssue({ id: 2, number: 8, title: '토큰 갱신', type: makeTaskType(), childCount: 1 })
const EPIC = createIssue({ id: 3, number: 9, title: '인증 개편', type: makeEpicType(), childCount: 2 })

/** 메뉴를 여는 단추와, 캐시만 바꾼 뒤 훅을 다시 그리게 하는 단추. */
function Harness({ issue, selected }: { issue: IssueResponse; selected?: ReadonlySet<number> }) {
  const [, setTick] = useState(0)
  const { openMenu, sheets } = useIssueRowActions({ projectKey: 'WP', canEdit: true, statuses: [], selected })
  return (
    <>
      <button onClick={() => openMenu(issue, { x: 0, y: 0, align: 'start' })}>열기</button>
      <button onClick={() => setTick((n) => n + 1)}>다시 그리기</button>
      {sheets}
    </>
  )
}

function seedSearchCache(queryClient: QueryClient, items: IssueResponse[]) {
  act(() => {
    queryClient.setQueryData(SEARCH_KEY, { pages: [createIssueSearchResponse(items, null)], pageParams: [null] })
  })
}

/** 메뉴가 열릴 때 나가는 조회 — 에픽 후보 검색·유형·멤버. */
const menuHandlers = (members: MemberResponse[]) => [
  http.get('/api/v1/projects/WP/issues', () => HttpResponse.json(createIssueSearchResponse([], null))),
  http.get('/api/v1/projects/WP/types', () => HttpResponse.json(systemTypes())),
  http.get('/api/v1/projects/WP/members', () => HttpResponse.json(members)),
]

/** 행 메뉴의 「삭제」를 골라 확인 창을 띄운다. */
async function openDelete(issue: IssueResponse, selected?: ReadonlySet<number>) {
  keepClosingDialogContent()
  const deleted: string[] = []
  const view = renderScreen(<Harness issue={issue} selected={selected} />, {
    handlers: [
      ...menuHandlers([ME]),
      http.delete('/api/v1/projects/WP/issues/:number', ({ params }) => {
        deleted.push(String(params.number))
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  seedSearchCache(view.queryClient, [TASK, OTHER, EPIC])
  await view.user.click(screen.getByRole('button', { name: '열기' }))
  await view.user.click(await screen.findByTestId('row-menu-delete'))
  const dialog = await screen.findByRole('alertdialog')
  const ok = within(dialog).getByRole('button', { name: '삭제' })
  return { ...view, deleted, dialog, ok }
}

const CASES = [
  {
    name: '단건(하위 2개)',
    issue: TASK,
    selected: undefined,
    texts: ['이슈 삭제', '「로그인 세션 만료 처리」에는 하위 태스크가 2개 있습니다.'],
    deletes: ['7'],
  },
  {
    name: '에픽 단건',
    issue: EPIC,
    selected: undefined,
    texts: ['에픽 삭제', '「인증 개편」에는 하위 이슈가 2개 있습니다.'],
    deletes: ['9'],
  },
  {
    name: '여러 건(선택 2개, 하위 3개)',
    issue: TASK,
    selected: new Set([7, 8]),
    texts: ['선택한 2개 이슈를 삭제할까요?', '하위 태스크 3개도 함께 삭제됩니다.'],
    deletes: ['7', '8'],
  },
]

// 여러 건의 「하위 태스크 n개」는 검색 캐시에서 세므로, 삭제 뒤 캐시에서 행이 빠져도 수가 남는지까지 본다.
describe.each(CASES)('이슈 삭제 확인 창이 닫히는 동안 — $name (WP-3487)', ({ issue, selected, texts, deletes }) => {
  test('취소해도 글이 남고, 닫히는 창의 「삭제」는 지우지 않는다', async () => {
    const { dialog, ok, deleted } = await openDelete(issue, selected)

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
    expectClosingWith(dialog, texts)

    fireEvent.click(ok)
    await settle()
    expect(deleted).toEqual([])
  })

  test('삭제 뒤 캐시에서 행이 빠져도 글이 남고, 다시 눌러도 더 지우지 않는다', async () => {
    const { dialog, ok, deleted, queryClient } = await openDelete(issue, selected)

    fireEvent.click(ok)
    expectClosingWith(dialog, texts)
    await waitFor(() => expect(deleted).toEqual(deletes))

    seedSearchCache(queryClient, [])
    fireEvent.click(screen.getByText('다시 그리기'))
    fireEvent.click(ok)
    await settle()
    expectClosingWith(dialog, texts)
    expect(deleted).toEqual(deletes)
  })
})

// 이미 담당인 AI 에게 「AI에게 맡기기」를 하면 바뀐 게 없어 PATCH 도 성공 토스트도 없어야 한다(WP-2642 반려 후속).
// UI 는 위임된 이슈에서 이 항목을 숨기므로, 가드가 막는 경로(항목이 보였을 때)를 만들려고 항목 판정만 켠다.
describe('useIssueRowActions — 빈 diff', () => {
  const BOT = createAgentMember({ userId: 99, name: '트리스타나' })
  const DELEGATED = createIssue({
    ...TASK,
    assignees: [{ id: 99, username: BOT.username, name: BOT.name, kind: 'AGENT' }],
  })

  beforeEach(() => {
    viewport.setWidth(MOBILE_VIEWPORT.width)
    menu.forceAi = true
  })
  afterEach(() => {
    // 아직 떠 있는 화면이 폭 변화를 듣는다 — act 로 감싼다.
    act(() => viewport.setWidth(DESKTOP_WIDTH))
    menu.forceAi = false
  })

  test('이미 담당인 AI 에게 맡기기는 PATCH 도 성공 토스트도 없다', async () => {
    const patches: unknown[] = []
    const { user } = renderScreen(<Harness issue={DELEGATED} />, {
      handlers: [
        ...menuHandlers([ME, BOT]),
        http.patch('/api/v1/projects/WP/issues/7/assignees', async ({ request }) => {
          patches.push(await request.json())
          return HttpResponse.json([])
        }),
      ],
    })
    await user.click(screen.getByRole('button', { name: '열기' }))
    await user.click(await screen.findByText('AI에게 맡기기'))
    // 요청이 나갔다면 비동기로 도착한다 — 잠시 기다린 뒤 없음을 본다(부재 확인이라 고정 대기).
    await settleAbsence(150)
    expect(patches).toEqual([])
    expect(screen.queryByText('트리스타나에게 맡겼습니다')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('AI에게 맡기기')).not.toBeInTheDocument())
  })
})
