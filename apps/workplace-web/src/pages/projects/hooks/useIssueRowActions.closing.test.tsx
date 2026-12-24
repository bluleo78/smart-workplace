// 이슈 행 삭제 확인 창이 닫히는 동안의 글·재누름(WP-3487) — 데스크톱 행 메뉴로 구동한다.
// 여러 건의 「하위 태스크 n개」는 검색 캐시에서 세므로, 삭제 뒤 캐시에서 행이 빠져도 수가 남는지까지 본다.
import type { QueryClient } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { expectClosingWith, keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { renderScreen } from '@/test/renderScreen'

import { createIssue, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { makeEpicType, makeTaskType, systemTypes } from '../../../../e2e/factories/issueType.factory'
import { createMember } from '../../../../e2e/factories/project.factory'
import type { IssueResponse } from '../../../types/issue'
import { useIssueRowActions } from './useIssueRowActions'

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

/** 행 메뉴의 「삭제」를 골라 확인 창을 띄운다. */
async function openDelete(issue: IssueResponse, selected?: ReadonlySet<number>) {
  keepClosingDialogContent()
  const deleted: string[] = []
  const view = renderScreen(<Harness issue={issue} selected={selected} />, {
    handlers: [
      // 메뉴가 열리면 에픽 후보를 검색으로 받는다.
      http.get('/api/v1/projects/WP/issues', () => HttpResponse.json(createIssueSearchResponse([], null))),
      http.get('/api/v1/projects/WP/types', () => HttpResponse.json(systemTypes())),
      http.get('/api/v1/projects/WP/members', () => HttpResponse.json([ME])),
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
