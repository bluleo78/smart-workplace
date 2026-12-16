// 담당 팝오버의 시작 안내·경고 줄과 저장 본문(WP-2120) — 시작은 서버가 담당 지정과 함께 하므로 웹은 바꾼 담당(add·remove, WP-2642)만 보낸다.
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { AssigneePickerPopover } from './AssigneePickerPopover'

const API = '/api/v1'
const list = [{ id: 5, name: '데모 개발', enabled: true, activeVersionNo: 7, draftChanged: false, assignedStart: true }]
const members = [
  { userId: 1, username: 'me', name: '나', kind: 'HUMAN', isActive: true, role: 'MEMBER' },
  { userId: 3, username: 'developer14@iacloud.kr', name: '개발AI', kind: 'AGENT', isActive: true, role: 'MEMBER' },
  { userId: 4, username: 'dong', name: '동희', kind: 'HUMAN', isActive: true, role: 'MEMBER' },
]
const noRun = { runId: null, status: null, revision: 0, workflowId: null, versionNo: null, currentNode: null, outcomes: [], path: [], remainingNodeKeys: [], context: {} }

interface Opts {
  wfList?: object[]
  preview?: object | 'fail'
  closed?: boolean
}

function setup({ wfList = list, preview = { start: null, blocked: null, active: false, startRoles: [] }, closed = false }: Opts = {}) {
  const puts: Record<string, unknown>[] = []
  const previews: Record<string, unknown>[] = []
  renderScreen(
    <AssigneePickerPopover projectKey="WP" issueNumber={1} current={[{ id: 1, username: 'me', name: '나', kind: 'HUMAN' } as never]} issueId={7} projectId={9} closed={closed} />,
    {
      handlers: [
        http.get(`${API}/projects/WP/members`, () => HttpResponse.json(members)),
        http.get(`${API}/projects/9/workflows`, () => HttpResponse.json(wfList)),
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(noRun)),
        http.post(`${API}/issues/7/workflow/assign-preview`, async ({ request }) => {
          previews.push((await request.json()) as Record<string, unknown>)
          return preview === 'fail' ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(preview)
        }),
        http.patch(`${API}/projects/WP/issues/1/assignees`, async ({ request }) => {
          puts.push((await request.json()) as Record<string, unknown>)
          return HttpResponse.json([])
        }),
      ],
    },
  )
  return { puts, previews, user: userEvent.setup() }
}

// WP-2639 — 개인 프로젝트의 허용 밖 AI(서버가 assignable=false)는 후보에 없고, 이미 담당이면 칩으로 남아 뺄 수 있다.
describe('담당 팝오버 허용 밖 AI', () => {
  const personalMembers = [
    { userId: 1, username: 'me', name: '나', kind: 'HUMAN', active: true, role: 'OWNER', assignable: true },
    { userId: 3, username: 'developer14@iacloud.kr', name: '개발AI', kind: 'AGENT', active: true, role: 'MEMBER', assignable: false },
    { userId: 6, username: 'myagent', name: '내비서', kind: 'AGENT', active: true, role: 'MEMBER', assignable: true },
  ]

  function setupPersonal(current: object[]) {
    const puts: Record<string, unknown>[] = []
    renderScreen(
      <AssigneePickerPopover projectKey="WP" issueNumber={1} current={current as never} issueId={7} projectId={9} />,
      {
        handlers: [
          http.get(`${API}/projects/WP/members`, () => HttpResponse.json(personalMembers)),
          http.get(`${API}/projects/9/workflows`, () => HttpResponse.json([])),
          http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(noRun)),
          // 증분 PATCH(WP-2642) — 바꾼 담당(add·remove)만 보낸다.
          http.patch(`${API}/projects/WP/issues/1/assignees`, async ({ request }) => {
            puts.push((await request.json()) as Record<string, unknown>)
            return HttpResponse.json([])
          }),
        ],
      },
    )
    return { puts, user: userEvent.setup() }
  }

  test('assigneePopover_notAssignableAgent_isNotACandidate', async () => {
    const { user } = setupPersonal([{ id: 1, username: 'me', name: '나', kind: 'HUMAN' }])
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    expect(await screen.findByRole('checkbox', { name: '내비서' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '나' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '개발AI' })).not.toBeInTheDocument()
  })

  test('assigneePopover_alreadyAssignedNotAssignableAgent_staysAndCanBeRemoved', async () => {
    const { user, puts } = setupPersonal([{ id: 3, username: 'developer14@iacloud.kr', name: '개발AI', kind: 'AGENT' }])
    // 이미 담당이라 칩으로 남는다.
    expect(await screen.findByTestId('issue-assignee-3')).toBeInTheDocument()
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ add: [], remove: [3] }]))
  })
})

describe('담당 팝오버 시작 안내', () => {
  test('assigneePopover_startRolePick_showsStartHint', async () => {
    const { user, previews } = setup({ preview: { start: { workflowId: 5, workflowName: '데모 개발', stageName: '개발' }, blocked: null, active: false, startRoles: ['developer'] } })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    expect(await screen.findByText('▶ 지정하면 「데모 개발」이 개발 단계부터 시작됩니다')).toBeInTheDocument()
    expect(previews.at(-1)).toEqual({ userIds: [1, 3] })
  })

  test('assigneePopover_nonMatchingAgent_showsWarning', async () => {
    const { user } = setup({ preview: { start: null, blocked: null, active: false, startRoles: ['developer'] } })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    expect(await screen.findByText('⚠ 워크플로우가 켜진 프로젝트라 developer14 는 이 할당으로 일하지 않습니다 · 시작 조건: developer 역할')).toBeInTheDocument()
  })

  test('assigneePopover_blockedStart_showsCannotStartWarning', async () => {
    const { user } = setup({ preview: { start: { workflowId: 5, workflowName: '데모 개발', stageName: '개발' }, blocked: { message: '개발 단계 담당이 필요해요' }, active: false, startRoles: ['developer'] } })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    expect(await screen.findByText('⚠ 이 담당으로는 「데모 개발」을 시작할 수 없어 저장되지 않습니다 · 개발 단계 담당이 필요해요')).toBeInTheDocument()
    expect(screen.queryByText(/지정하면/)).not.toBeInTheDocument()
  })

  test('assigneePopover_activeRun_nonMatchingAgent_showsNoWarning', async () => {
    const { user, previews } = setup({ preview: { start: null, blocked: null, active: true, startRoles: ['developer'] } })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    await waitFor(() => expect(previews).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('assign-start-hint')).not.toBeInTheDocument()
  })

  test('assigneePopover_nonMatchingHuman_showsNoLine', async () => {
    const { user, previews } = setup({ preview: { start: null, blocked: null, active: false, startRoles: ['developer'] } })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '동희' }))
    await waitFor(() => expect(previews).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('assign-start-hint')).not.toBeInTheDocument()
  })

  test('assigneePopover_close_sendsOnlyAddRemove', async () => {
    const { user, puts } = setup({ preview: { start: { workflowId: 5, workflowName: '데모 개발', stageName: '개발' }, blocked: null, active: false, startRoles: [] } })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    await screen.findByTestId('assign-start-hint')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ add: [3], remove: [] }]))
  })

  // WP-2642 반려 후속 — 안내 기준은 편집기를 연 시점(baseline)이다. 열어 둔 사이 current 가 바뀌어(다른 세션이 개발AI 를 넣음)
  // 도 내가 고른 개발AI 는 「새로 더한 사람」이어야 한다 — live current 기준이면 더한 게 아니라 판정해 안내가 사라진다.
  test('assigneePopover_currentChangesWhileOpen_stillHintsForPickedAgent', async () => {
    const previews: Record<string, unknown>[] = []
    const handlers = [
      http.get(`${API}/projects/WP/members`, () => HttpResponse.json(members)),
      http.get(`${API}/projects/9/workflows`, () => HttpResponse.json(list)),
      http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(noRun)),
      http.post(`${API}/issues/7/workflow/assign-preview`, async ({ request }) => {
        previews.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json({ start: { workflowId: 5, workflowName: '데모 개발', stageName: '개발' }, blocked: null, active: false, startRoles: [] })
      }),
    ]
    const me = { id: 1, username: 'me', name: '나', kind: 'HUMAN' } as never
    const bot = { id: 3, username: 'developer14@iacloud.kr', name: '개발AI', kind: 'AGENT' } as never
    let setCurrent: (c: never[]) => void = () => {}
    function Harness() {
      const [current, set] = useState<never[]>([me])
      setCurrent = set
      return <AssigneePickerPopover projectKey="WP" issueNumber={1} current={current} issueId={7} projectId={9} />
    }
    renderScreen(<Harness />, { handlers })
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    await screen.findByTestId('assign-start-hint')
    // 열어 둔 사이 다른 세션이 개발AI 를 담당에 넣어 current 가 바뀐다.
    act(() => setCurrent([me, bot]))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getByTestId('assign-start-hint')).toBeInTheDocument()
  })

  test('assigneePopover_previewFails_noLine_saveStillWorks', async () => {
    const { user, puts, previews } = setup({ preview: 'fail' })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    await waitFor(() => expect(previews).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('assign-start-hint')).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ add: [3], remove: [] }]))
  })

  test('assigneePopover_removeOnly_doesNotAskPreview', async () => {
    const { user, previews, puts } = setup()
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '나' }))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ add: [], remove: [1] }]))
    expect(previews).toEqual([])
  })

  test('assigneePopover_disabledProject_doesNotAskPreview', async () => {
    const { user, previews } = setup({ wfList: [] })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    await new Promise((r) => setTimeout(r, 100))
    expect(previews).toEqual([])
    expect(screen.queryByTestId('assign-start-hint')).not.toBeInTheDocument()
  })

  // WP-2182 리뷰 후속 — 켜진 정의가 있어도 담당 지정 트리거가 없으면(라벨 추가만 등) 서버는 담당 지정으로 시작하지 않고 AI 를 깨운다.
  // 그래서 「AI 는 이 할당으로 일하지 않습니다」 경고를 띄우지 않고 미리보기도 묻지 않는다.
  test('assigneePopover_noAssignedStartWorkflow_doesNotAskPreview', async () => {
    const { user, previews } = setup({
      wfList: [{ ...list[0], assignedStart: false }],
      preview: { start: null, blocked: null, active: false, startRoles: ['developer'] },
    })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    await new Promise((r) => setTimeout(r, 100))
    expect(previews).toEqual([])
    expect(screen.queryByTestId('assign-start-hint')).not.toBeInTheDocument()
  })

  test('assigneePopover_closedIssue_doesNotAskPreview', async () => {
    const { user, previews, puts } = setup({ closed: true })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
    await new Promise((r) => setTimeout(r, 100))
    expect(previews).toEqual([])
    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ add: [3], remove: [] }]))
  })
})
