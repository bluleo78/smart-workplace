// 라벨·담당자 편집기의 증분 PATCH(WP-2642) — 편집기를 연 사이 다른 세션이 넣은 항목(current 변경)이 있어도
// 닫을 때는 연 시점 대비 사용자가 바꾼 것(add·remove)만 보낸다. 데스크톱 담당 팝오버와 모바일 라벨·담당 시트를 본다
// (데스크톱 라벨 팝오버는 labelInlineCreate.test, 행 메뉴는 issueRowMenu.test, AI 분류 제안은 issueAiClassify.test).
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { createLabel, toLabelSummary } from '../../../e2e/factories/label.factory'
import { createMember } from '../../../e2e/factories/project.factory'
import { AssigneePickerPopover } from './components/AssigneePickerPopover'
import { IssueMobilePropertyChips } from './components/mobile/IssueMobilePropertyChips'

mockViewport()

const KEY = 'WP'
const BASE = `/api/v1/projects/${KEY}`
const ME = { id: 1, username: 'me', name: '나', kind: 'HUMAN' } as const
const LEE = { id: 3, username: 'lee', name: '이검수', kind: 'HUMAN' } as const
const members = [
  createMember({ userId: 1, username: 'me', name: '나' }),
  createMember({ userId: 2, username: 'kim', name: '김개발' }),
  createMember({ userId: 3, username: 'lee', name: '이검수' }),
]
const bug = createLabel({ id: 1, name: 'bug' })
const minor = createLabel({ id: 2, name: 'minor' })
const extra = createLabel({ id: 3, name: '탐색확인' })

/** PATCH 본문을 모으는 핸들러 — 라벨·담당 둘 다. */
function patchHandlers(patches: { labels: unknown[]; assignees: unknown[] }) {
  return [
    http.get(`${BASE}/members`, () => HttpResponse.json(members)),
    http.get(`${BASE}/statuses`, () => HttpResponse.json([])),
    http.get(`${BASE}/types`, () => HttpResponse.json([])),
    http.get(`${BASE}/labels`, () => HttpResponse.json([bug, minor, extra])),
    http.patch(`${BASE}/issues/1/labels`, async ({ request }) => {
      patches.labels.push(await request.json())
      return HttpResponse.json([])
    }),
    http.patch(`${BASE}/issues/1/assignees`, async ({ request }) => {
      patches.assignees.push(await request.json())
      return HttpResponse.json([])
    }),
  ]
}

describe('담당 팝오버 — 열어 둔 사이 current 가 바뀐 경우', () => {
  function Harness() {
    const [current, setCurrent] = useState<(typeof ME | typeof LEE)[]>([ME])
    return (
      <>
        <button type="button" data-testid="external-update" onClick={() => setCurrent([ME, LEE])}>
          외부 갱신
        </button>
        <AssigneePickerPopover projectKey={KEY} issueNumber={1} current={current as never} />
      </>
    )
  }

  async function openHarness() {
    const patches = { labels: [] as unknown[], assignees: [] as unknown[] }
    const view = renderScreen(<Harness />, { path: `/projects/${KEY}/issues/1`, handlers: patchHandlers(patches) })
    await view.user.click(screen.getByTestId('assignee-picker-trigger'))
    await screen.findByTestId('assignee-picker')
    await screen.findByTestId('assignee-option-2')
    // fireEvent.click — 바깥 pointerdown 으로 팝오버가 닫히지 않게 한다. 다른 세션이 3번 담당을 넣은 뒤의 재조회를 흉내 낸다.
    fireEvent.click(screen.getByTestId('external-update'))
    return { ...view, patches }
  }

  test('다른 사람을 체크해 닫으면 add 만 간다 — 그사이 들어온 담당을 remove 하지 않는다', async () => {
    const { patches, user } = await openHarness()
    await user.click(screen.getByTestId('assignee-option-2'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(patches.assignees).toEqual([{ add: [2], remove: [] }]))
  })

  test('원래 담당자만 해제하고 닫으면 그 사람만 remove 된다', async () => {
    const { patches, user } = await openHarness()
    await user.click(screen.getByTestId('assignee-option-1'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(patches.assignees).toEqual([{ add: [], remove: [1] }]))
  })
})

describe('모바일 속성 칩 시트 — 열어 둔 사이 issue 가 바뀐 경우', () => {
  function Harness() {
    const [issue, setIssue] = useState(createIssue({ projectKey: KEY, number: 1, labels: [toLabelSummary(bug)], assignees: [ME] }))
    return (
      <>
        <button
          type="button"
          data-testid="external-update"
          onClick={() => setIssue((i) => ({ ...i, labels: [toLabelSummary(bug), toLabelSummary(extra)], assignees: [ME, LEE] }))}
        >
          외부 갱신
        </button>
        <IssueMobilePropertyChips
          projectKey={KEY}
          issue={issue}
          canEditWorkflow
          updatePending={false}
          onPatch={() => {}}
          fields={['assignee', 'label']}
        />
      </>
    )
  }

  async function openHarness() {
    const patches = { labels: [] as unknown[], assignees: [] as unknown[] }
    const view = renderScreen(<Harness />, { path: `/projects/${KEY}/issues/1`, handlers: patchHandlers(patches) })
    return { ...view, patches }
  }

  test('라벨 시트 — 다른 라벨을 고르면 add 만, 원래 라벨을 빼면 그 라벨만 remove', async () => {
    const { patches, user } = await openHarness()
    await waitFor(() => expect(screen.getByTestId('mobile-prop-label')).toBeEnabled())
    await user.click(screen.getByTestId('mobile-prop-label'))
    let sheet = await screen.findByTestId('issue-label-sheet')
    fireEvent.click(screen.getByTestId('external-update'))
    await user.click(within(sheet).getByTestId('multi-option-2'))
    await user.click(within(sheet).getByTestId('issue-label-sheet-done'))
    await waitFor(() => expect(patches.labels).toEqual([{ add: [2], remove: [] }]))

    await user.click(screen.getByTestId('mobile-prop-label'))
    sheet = await screen.findByTestId('issue-label-sheet')
    await user.click(within(sheet).getByTestId('multi-option-1'))
    await user.click(within(sheet).getByTestId('issue-label-sheet-done'))
    await waitFor(() => expect(patches.labels).toEqual([{ add: [2], remove: [] }, { add: [], remove: [1] }]))
  })

  test('담당 시트 — 다른 사람을 고르면 add 만 간다', async () => {
    const { patches, user } = await openHarness()
    await user.click(screen.getByTestId('mobile-prop-assignee'))
    const sheet = await screen.findByTestId('issue-assignee-sheet')
    fireEvent.click(screen.getByTestId('external-update'))
    await user.click(within(sheet).getByTestId('multi-option-2'))
    await user.click(within(sheet).getByTestId('issue-assignee-sheet-done'))
    await waitFor(() => expect(patches.assignees).toEqual([{ add: [2], remove: [] }]))
  })
})
