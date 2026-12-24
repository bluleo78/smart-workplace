// 이슈 행·카드 「⋯」/우클릭 메뉴(WP-273) — 화면 테스트(WP-971, WP-1002 에서 목록 화면(ProjectDetailPage)만 띄우게 바꿈).
// 메뉴 항목 구성(권한·선택 여부)과 고른 항목의 요청 payload 는 브라우저 없이 판정되므로
// e2e/pages/projects/issue-row-menu.spec.ts 에서 옮겼다. 호버 때만 보이는 ⋯(@input)과 클립보드 복사(@platform)는 E2E 에 남는다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, test } from 'vitest'

import { SendToChatHost } from '@/components/share/SendToChatHost'
import { closeSendToChat } from '@/lib/sendToChat'
import { renderProjectScreen } from '@/test/kits/projects/projectDetailScreen'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { nextFrames } from '@/test/nextFrames'
import type { ScreenUser } from '@/test/renderScreen'
import { renderWithProviders } from '@/test/renderWithProviders'

import { createCycle } from '../../../e2e/factories/cycle.factory'
import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { makeEpicType, makeTaskType, systemTypes } from '../../../e2e/factories/issueType.factory'
import { createAgentMember, createMember, createProject } from '../../../e2e/factories/project.factory'
import { statusFieldsOf } from '../../../e2e/factories/projectStatus.factory'

const KEY = 'WP'
const ISSUES = `/api/v1/projects/${KEY}/issues`

// 보는 사람(id 1)은 OWNER 가 아닌 MEMBER — 삭제는 보고자일 때만 보여야 한다.
const ME = createMember({ userId: 1, name: '테스트 사용자', username: 'testuser', role: 'MEMBER' })
const KIM = createMember({ userId: 2, name: '김개발', username: 'kim', role: 'MEMBER' })
const BOT = createAgentMember({ userId: 99, name: '트리스타나' })
const EPIC = createIssue({ id: 10, number: 10, projectKey: KEY, title: '결제 안정화', type: makeEpicType(), childCount: 3, childDoneCount: 1 })
const A = createIssue({ id: 1, number: 7, projectKey: KEY, title: '로그인 세션 만료 처리', type: makeTaskType(), status: 'TODO', priority: 'MID', reporterId: 1, assignees: [{ id: 2, username: 'kim', name: '김개발', kind: 'HUMAN' }] })
const B = createIssue({ id: 2, number: 8, projectKey: KEY, title: '알림 인박스 지연', type: makeTaskType(), status: 'TODO', priority: 'LOW', reporterId: 5 })
const C = createIssue({ id: 3, number: 9, projectKey: KEY, title: '첨부 미리보기 깨짐', type: makeTaskType(), status: 'IN_PROGRESS', priority: 'HIGH', reporterId: 1 })

type Call = { method: string; path: string; body: unknown }

/** 목록·메타·변경 API — 변경은 메모리 db 에 반영해 재조회에도 유지된다. 쓰기 요청은 calls 에 쌓는다. */
function issueApi(members = [ME, KIM, BOT], issues = [A, B, C]) {
  const db = new Map(issues.map((i) => [i.number, structuredClone(i)]))
  const calls: Call[] = []
  // 삭제 손잡이(WP-3378) — hold 가 있으면 DELETE 응답을 붙잡고, fail 이면 500(지우지 않음)이다.
  // missing 의 번호는 이미 지워진 이슈처럼 404 를 주고 재조회에서 빠진다(부모와 함께 지워진 하위·다른 사람이 먼저 지운 이슈).
  const del = { hold: null as Promise<void> | null, fail: false, missing: [] as number[] }
  // 사이클 보기(WP-3378) — 구간별(cycle 파라미터) 이슈 번호. 비어 있으면 사이클이 없다.
  const cycleRows: Record<string, number[]> = {}
  // 변경 손잡이(WP-3467) — 이 번호의 PATCH 는 500 이고 db 에 반영하지 않는다(일괄 작업에서 고른 행 일부가 남는 상황).
  const patch = { fail: [] as number[] }
  // 목록 조회 손잡이(WP-3467) — hold 가 있으면 재조회 응답을 붙잡는다(변경 뒤 재조회가 메뉴가 닫힌 뒤에 오는 실제 순서).
  const search = { hold: null as Promise<void> | null }
  const handlers = [
    http.get(`/api/v1/projects/${KEY}/cycles`, () =>
      HttpResponse.json(Object.keys(cycleRows).length > 0 ? [createCycle({ id: 1, name: '스프린트 1', status: 'ACTIVE' })] : []),
    ),
    http.get(`/api/v1/projects/${KEY}/cycles/progress`, () => HttpResponse.json([])),
    http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(createProject({ key: KEY, type: 'TEAM', viewerIsMember: true }))),
    http.get(`/api/v1/projects/${KEY}/types`, () => HttpResponse.json(systemTypes())),
    http.get(`/api/v1/projects/${KEY}/members`, () => HttpResponse.json(members)),
    http.get(`/api/v1/projects/${KEY}/views`, () => HttpResponse.json([])),
    http.get(ISSUES, async ({ request }) => {
      await search.hold
      const url = new URL(request.url)
      const status = url.searchParams.get('status')
      const statusId = url.searchParams.get('statusId')
      const cycle = url.searchParams.get('cycle')
      // 우선순위·담당자('null' = 미지정)·에픽 필터(WP-3467) — 파라미터가 있을 때만 거른다. 변경 뒤 재조회에서 행이 빠지게 하기 위한 것.
      const priority = url.searchParams.get('priority')
      const assignee = url.searchParams.get('assignee')
      const parent = url.searchParams.get('parent')
      const all = [...db.values()]
        .filter((i) => !statusId || String(i.statusId) === statusId)
        .filter((i) => !cycle || !cycleRows[cycle] || cycleRows[cycle].includes(i.number))
        .filter((i) => !priority || priority.split(',').includes(i.priority))
        .filter((i) => !assignee || (i.assignees.length === 0 ? assignee.split(',').includes('null') : i.assignees.some((a) => assignee.split(',').includes(String(a.id)))))
        .filter((i) => !parent || String(i.parent?.number) === parent)
        // 종료 이슈 숨김(목록·보드 기본) — 진행 중 사이클의 이슈만 남는 서버 규칙 중 사이클 없는 이슈만 흉내 낸다.
        .filter((i) => url.searchParams.get('hideInactiveClosed') !== 'true' || !['DONE', 'CANCELED'].includes(i.status))
      const list =
        url.searchParams.get('type') === String(makeEpicType().id)
          ? [EPIC]
          : status
            ? all.filter((i) => status.split(',').includes(i.status))
            : all
      return HttpResponse.json(createIssueSearchResponse(list, null))
    }),
    http.all(`${ISSUES}/:num/:sub?`, async ({ request, params }) => {
      if (request.method === 'GET') return undefined
      const num = Number(params.num)
      const sub = params.sub as string | undefined
      const text = await request.text()
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : null
      calls.push({ method: request.method, path: new URL(request.url).pathname, body })
      const it = db.get(num)
      if (request.method === 'DELETE') {
        await del.hold
        if (del.fail) return new HttpResponse(null, { status: 500 })
        db.delete(num)
        return new HttpResponse(null, { status: del.missing.includes(num) ? 404 : 204 })
      }
      if (patch.fail.includes(num)) return new HttpResponse(null, { status: 500 })
      if (it && sub === 'parent' && body?.parentNumber == null) it.parent = null
      if (it && sub === 'status') Object.assign(it, body?.statusId != null ? statusFieldsOf(body.statusId as number) : { status: body?.status })
      if (it && sub === undefined && body?.priority) it.priority = body.priority as typeof it.priority
      // 일괄 담당자 지정(WP-3467)은 PUT { userIds } 로 집합을 통째로 바꾼다.
      if (it && sub === 'assignees' && request.method === 'PUT') {
        it.assignees = (body?.userIds as number[]).map((id) => {
          const m = members.find((x) => x.userId === id)!
          return { id, username: m.username, name: m.name, kind: m.kind }
        })
        return HttpResponse.json(it.assignees)
      }
      if (it && sub === 'assignees') {
        // 증분 PATCH(WP-2642) — 지금 담당에 add 를 더하고 remove 를 뺀다.
        const add = (body?.add as number[]) ?? []
        const remove = (body?.remove as number[]) ?? []
        const ids = [...it.assignees.map((a) => a.id).filter((id) => !remove.includes(id)), ...add.filter((id) => !it.assignees.some((a) => a.id === id))]
        it.assignees = ids.map((id) => {
          const m = members.find((x) => x.userId === id)!
          return { id, username: m.username, name: m.name, kind: m.kind }
        })
        return HttpResponse.json(it.assignees)
      }
      return HttpResponse.json(it ?? {})
    }),
  ]
  return { handlers, calls, del, cycleRows, patch, search }
}

/**
 * 하위 메뉴를 연다 — jsdom 은 레이아웃이 없어 Radix 하위 메뉴의 포인터 유예 영역 계산이 늘 「벗어남」이라
 * 호버로 열면 항목으로 포인터를 옮기는 순간 닫힌다. 키보드(→)로 열면 같은 메뉴 상태를 레이아웃 없이 만든다.
 */
async function openSubmenu(user: ScreenUser, testId: string) {
  ;(await screen.findByTestId(testId)).focus()
  await user.keyboard('{ArrowRight}')
}

/** 목록(또는 보드)을 열고 첫 행이 뜰 때까지 기다린다. */
async function open(view = 'list&group=none', members?: Parameters<typeof issueApi>[0], issues?: Parameters<typeof issueApi>[1]) {
  const api = issueApi(members, issues)
  const page = renderProjectScreen(`/projects/${KEY}?view=${view}`, { handlers: api.handlers })
  await screen.findByTestId(view.startsWith('board') ? 'issue-card-7' : 'issue-row-7')
  return { ...page, api }
}

describe('이슈 행 메뉴 — 목록', () => {
  test('우클릭 → 상태 › 진행 중 → PATCH statusId, 행 아이콘이 바로 바뀐다', async () => {
    const { user, api } = await open()
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-8') })
    await openSubmenu(user, 'row-menu-status')
    await user.click(await screen.findByTestId('row-menu-status-2'))
    await waitFor(() => expect(api.calls).toEqual([{ method: 'PATCH', path: `${ISSUES}/8/status`, body: { statusId: 2 } }]))
    await waitFor(() => expect(screen.queryByTestId('issue-row-menu')).not.toBeInTheDocument())
    expect(await within(screen.getByTestId('issue-row-8')).findByLabelText('상태: 진행 중')).toBeInTheDocument()
  })

  test('우선순위 › 높음 → PATCH issue { priority: HIGH }', async () => {
    const { user, api } = await open()
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-8') })
    await openSubmenu(user, 'row-menu-priority')
    await user.click(await screen.findByTestId('row-menu-priority-HIGH'))
    await waitFor(() => expect(api.calls).toEqual([{ method: 'PATCH', path: `${ISSUES}/8`, body: { priority: 'HIGH' } }]))
  })

  test('담당자 › 체크 토글은 기존 담당자를 유지한 채 추가·제거하고, 메뉴는 열려 있다', async () => {
    const { user, api } = await open()
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-7') })
    await openSubmenu(user, 'row-menu-assignee')
    expect(await screen.findByTestId('row-menu-assignee-2')).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByTestId('row-menu-assignee-1'))
    await waitFor(() => expect(api.calls[0]).toEqual({ method: 'PATCH', path: `${ISSUES}/7/assignees`, body: { add: [1], remove: [] } }))
    await waitFor(() => expect(screen.getByTestId('row-menu-assignee-1')).toHaveAttribute('aria-checked', 'true'))
    await user.click(screen.getByTestId('row-menu-assignee-2'))
    await waitFor(() => expect(api.calls[1]?.body).toEqual({ add: [], remove: [2] }))
  })

  // WP-2918: 담당자 하위 메뉴가 사람 → AI · 그룹 → AI · 그룹 없음 구역 머리말로 나뉘고, 구역 안 AI 행엔 배지가 없다.
  test('담당자 › 사람·AI 그룹·그룹 없음 구역 머리말 순서로 나뉜다', async () => {
    const GROUPED = createAgentMember({ userId: 98, name: '개발봇', username: 'devbot', agentGroup: { id: 5, name: '개발', sortOrder: 0 } })
    const { user } = await open('list&group=none', [ME, KIM, BOT, GROUPED])
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-7') })
    await openSubmenu(user, 'row-menu-assignee')
    await screen.findByTestId('row-menu-assignee-2')
    expect(screen.getAllByTestId(/^assignee-section-/).map((h) => h.textContent)).toEqual(['사람', 'AI · 개발', 'AI · 그룹 없음'])
    expect(screen.getByTestId('row-menu-assignee-99')).toBeInTheDocument()
    expect(within(screen.getByTestId('row-menu-assignee-98')).queryByTestId('agent-badge')).not.toBeInTheDocument()
  })

  // WP-1160: 후보를 지금 담당자로 다시 계산해, 정지된 담당자를 해제하는 순간 줄이 말없이 사라졌다. 메뉴를 연 동안은 줄이 남아
  // 해제한 것이 보이고, 서버가 정지된 사람을 새로 넣는 것을 거부하므로(WP-487) 다시 체크는 막힌다(담당자 선택기와 같음).
  test('담당자 › 정지된 담당자를 해제해도 메뉴를 연 동안 줄이 남고, 다시 체크는 막힌다', async () => {
    const { user, api } = await open('list&group=none', [ME, { ...KIM, active: false }, BOT])
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-7') })
    await openSubmenu(user, 'row-menu-assignee')
    const kim = await screen.findByTestId('row-menu-assignee-2')
    expect(kim).toHaveAttribute('aria-checked', 'true')
    expect(kim).not.toHaveAttribute('aria-disabled')
    expect(kim).toHaveTextContent('비활성')
    await user.click(kim)
    await waitFor(() => expect(api.calls[0]).toEqual({ method: 'PATCH', path: `${ISSUES}/7/assignees`, body: { add: [], remove: [2] } }))
    await waitFor(() => expect(screen.getByTestId('row-menu-assignee-2')).toHaveAttribute('aria-checked', 'false'))
    expect(screen.getByTestId('row-menu-assignee-2')).toHaveAttribute('aria-disabled', 'true')
    await user.click(screen.getByTestId('row-menu-assignee-2'))
    expect(api.calls).toHaveLength(1)
  })

  test('AI에게 맡기기 → AI 멤버만 add 로 PATCH(기존 담당 유지), 이미 AI 담당이면 항목이 없다', async () => {
    const { user, api } = await open()
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-7') })
    await user.click(await screen.findByTestId('row-menu-ai'))
    await waitFor(() => expect(api.calls).toEqual([{ method: 'PATCH', path: `${ISSUES}/7/assignees`, body: { add: [99], remove: [] } }]))
    expect(await screen.findByText('트리스타나에게 맡겼습니다')).toBeInTheDocument()
    // 낙관적 반영 — 같은 행 메뉴를 다시 열면 위임 상태라 AI 항목이 사라진다.
    await waitFor(() => expect(screen.queryByTestId('issue-row-menu')).not.toBeInTheDocument())
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-7') })
    expect(await screen.findByTestId('row-menu-status')).toBeInTheDocument()
    expect(screen.queryByTestId('row-menu-ai')).not.toBeInTheDocument()
  })

  // WP-2639 — 개인 프로젝트에서 서버가 assignable=false 로 내린 AI 는 거절(400)되므로 「AI에게 맡기기」 후보에서 뺀다.
  test('AI에게 맡기기 → 허용 밖(assignable=false) AI 만 있으면 항목이 없다', async () => {
    const { user } = await open('list&group=none', [ME, KIM, { ...BOT, assignable: false }])
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-7') })
    expect(await screen.findByTestId('row-menu-status')).toBeInTheDocument()
    expect(screen.queryByTestId('row-menu-ai')).not.toBeInTheDocument()
  })

  test('AI에게 맡기기 → 허용 밖 AI 는 건너뛰고 허용 AI 하나에게 바로 맡긴다', async () => {
    const MINE = createAgentMember({ userId: 77, name: '내 비서', username: 'mine', assignable: true })
    const { user, api } = await open('list&group=none', [ME, KIM, { ...BOT, assignable: false }, MINE])
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-7') })
    await user.click(await screen.findByTestId('row-menu-ai'))
    await waitFor(() => expect(api.calls).toEqual([{ method: 'PATCH', path: `${ISSUES}/7/assignees`, body: { add: [77], remove: [] } }]))
  })

  test('같은 메뉴에서 담당자를 뺀 뒤 AI에게 맡기면 뺀 사람을 되살리지 않는다', async () => {
    const { user, api } = await open()
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-7') })
    await openSubmenu(user, 'row-menu-assignee')
    await user.click(await screen.findByTestId('row-menu-assignee-2'))
    await waitFor(() => expect(api.calls).toHaveLength(1))
    // 하위 메뉴만 닫고(←) 같은 메뉴에서 이어서 위임한다.
    await user.keyboard('{ArrowLeft}')
    await user.click(screen.getByTestId('row-menu-ai'))
    await waitFor(() => expect(api.calls.map((c) => c.body)).toEqual([{ add: [], remove: [2] }, { add: [99], remove: [] }]))
  })

  test('에픽 › 결제 안정화 → PUT parent', async () => {
    const { user, api } = await open()
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-8') })
    await openSubmenu(user, 'row-menu-epic')
    await user.click(await screen.findByTestId('row-menu-epic-10'))
    await waitFor(() => expect(api.calls[0]).toMatchObject({ path: `${ISSUES}/8/parent`, body: { parentNumber: 10 } }))
  })

  test('보고자가 아니면(OWNER 도 아님) 삭제 항목이 없고, 보고자면 확인 뒤 DELETE', async () => {
    const { user, api } = await open()
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-8') })
    expect(await screen.findByTestId('row-menu-status')).toBeInTheDocument()
    expect(screen.queryByTestId('row-menu-delete')).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('issue-row-menu')).not.toBeInTheDocument())

    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-7') })
    await user.click(await screen.findByTestId('row-menu-delete'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('로그인 세션 만료 처리')
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(api.calls).toEqual([{ method: 'DELETE', path: `${ISSUES}/7`, body: null }]))
  })

  test('「채팅·이슈로 보내기…」는 그 이슈 링크로 대화상자를 연다(WP-1236)', async () => {
    const { closeSendToChat, sendToChatTarget } = await import('@/lib/sendToChat')
    const { user } = await open()
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-9') })
    await user.click(await screen.findByTestId('row-menu-send-to-chat'))
    await waitFor(() =>
      expect(sendToChatTarget()).toMatchObject({ kind: 'issue', url: expect.stringMatching(/\/issues\/9$/), key: expect.stringMatching(/-9$/) }),
    )
    act(() => closeSendToChat())
  })

  test('체크한 줄이 하나면 ⇧⌘,·⌘. 의 대상이 그 이슈다 — 둘이면 대상이 없다(WP-1236)', async () => {
    // 단축키 자체(useShareHotkeys)는 앱 셸이 건다 — 여기선 목록이 등록한 대상(스토어)만 본다.
    const { shareTargetStore } = await import('@/lib/shareTarget')
    const { user } = await open()
    await user.click(screen.getByTestId('select-issue-7'))
    await waitFor(() => expect(shareTargetStore.get()).toMatchObject({ kind: 'issue', url: expect.stringMatching(/\/issues\/7$/) }))
    await user.click(screen.getByTestId('select-issue-8'))
    await waitFor(() => expect(shareTargetStore.get()).toBeNull())
  })

  test('선택된 행에서 열면 선택 전체에 적용, 선택 밖 행이면 그 행만', async () => {
    const { user, api } = await open()
    await user.click(screen.getByTestId('select-issue-7'))
    await user.click(screen.getByTestId('select-issue-8'))

    // 선택 밖 행(9) — 단건 메뉴.
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-9') })
    expect(await screen.findByTestId('row-menu-copy-link')).toBeInTheDocument()
    expect(screen.getByTestId('issue-row-menu')).not.toHaveTextContent('선택한')
    // 메뉴 이름(WP-3151) — 빈 앵커 span 을 가리키는 aria-labelledby 대신 「<키> 작업 메뉴」.
    expect(screen.getByRole('menu', { name: 'WP-9 작업 메뉴' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('issue-row-menu')).not.toBeInTheDocument())

    // 선택된 행(8) — 「선택한 2개 이슈」, 복사·에픽 없음, 우선순위 일괄.
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-8') })
    expect(await screen.findByTestId('issue-row-menu')).toHaveTextContent('선택한 2개 이슈')
    expect(screen.getByRole('menu', { name: '선택한 2개 이슈 작업 메뉴' })).toBeInTheDocument()
    expect(screen.queryByTestId('row-menu-copy-link')).not.toBeInTheDocument()
    expect(screen.queryByTestId('row-menu-epic')).not.toBeInTheDocument()
    expect(screen.getByTestId('row-menu-delete')).toHaveTextContent('2개 삭제')
    await openSubmenu(user, 'row-menu-priority')
    await user.click(await screen.findByTestId('row-menu-priority-LOW'))
    await waitFor(() =>
      expect(api.calls.map((c) => [c.path, c.body]).sort()).toEqual([
        [`${ISSUES}/7`, { priority: 'LOW' }],
        [`${ISSUES}/8`, { priority: 'LOW' }],
      ]),
    )
    // 일괄 작업 성공 → 선택 해제(일괄 바와 같은 동작).
    await waitFor(() => expect(screen.queryByTestId('issue-bulk-toolbar')).not.toBeInTheDocument())
  })
})

describe('이슈 행 메뉴 — 여러 개 삭제 확인창(WP-2035)', () => {
  test('선택 2개를 지우면 확인창 제목·본문의 대상 이름이 일반 명칭 「이슈」다', async () => {
    const { user } = await open()
    await user.click(screen.getByTestId('select-issue-7'))
    await user.click(screen.getByTestId('select-issue-8'))
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-row-8') })
    await user.click(await screen.findByTestId('row-menu-delete'))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByRole('heading', { name: '이슈 삭제' })).toBeInTheDocument()
    expect(dialog).toHaveTextContent('선택한 2개 이슈를 삭제할까요?')
  })
})

describe('이슈 카드 메뉴 — 보드', () => {
  // WP-3151: 열린 메뉴가 0 크기 빈 앵커 span 을 이름으로 가리켜 스크린리더가 「메뉴」만 읽었다 — 연 카드의 단추 이름과 같은 말로 읽힌다.
  test('카드 ⋯ 로 연 메뉴의 접근 이름이 「WP-8 작업 메뉴」다', async () => {
    const { user } = await open('board')
    await user.click(screen.getByTestId('issue-card-8-menu'))
    const menu = await screen.findByRole('menu', { name: 'WP-8 작업 메뉴' })
    expect(menu).not.toHaveAttribute('aria-labelledby')
  })

  test('카드 ⋯ → 상태 › 완료 → PATCH statusId, 상세로 이동하지 않는다', async () => {
    const { user, api, location } = await open('board')
    await user.click(screen.getByTestId('issue-card-8-menu'))
    expect(await screen.findByTestId('issue-row-menu')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}?view=board`)
    await openSubmenu(user, 'row-menu-status')
    await user.click(await screen.findByTestId('row-menu-status-3'))
    await waitFor(() => expect(api.calls).toEqual([{ method: 'PATCH', path: `${ISSUES}/8/status`, body: { statusId: 3 } }]))
  })

  test('키보드로 카드 ⋯ 메뉴에서 상태를 바꿔 카드가 다른 컬럼으로 옮겨도 초점이 그 카드의 ⋯ 단추로 돌아온다(WP-2844)', async () => {
    const { user } = await open('board')
    // 열 때의 ⋯ 단추는 상태가 바뀌면 옛 컬럼에서 사라진다 — 카드의 data-menu-origin(이슈 키)로 새 카드를 다시 찾아야 한다.
    act(() => screen.getByTestId('issue-card-8-menu').focus())
    await user.keyboard('{Enter}')
    expect(await screen.findByTestId('issue-row-menu')).toBeInTheDocument()
    await openSubmenu(user, 'row-menu-status')
    // 마지막 상태 고르기도 키보드로(하위 메뉴 항목에 초점 → Enter) — 키보드 흐름 그대로 초점이 돌아오는지 본다.
    ;(await screen.findByTestId('row-menu-status-2')).focus()
    await user.keyboard('{Enter}')
    // 진행 중 컬럼으로 옮겨진 같은 키의 카드를 기다린다.
    const moved = await within(screen.getByTestId('board-col-2')).findByTestId('issue-card-8')
    const menuButton = within(moved).getByRole('button', { name: `${KEY}-8 작업 메뉴` })
    await waitFor(() => expect(document.activeElement).toBe(menuButton))
  })

  test('카드 ⋯ → 삭제 → 취소하면 초점이 그 카드 안에 있다(WP-3302)', async () => {
    const { user } = await open('board')
    await user.click(screen.getByTestId('issue-card-7-menu'))
    await user.click(await screen.findByTestId('row-menu-delete'))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.getByTestId('issue-card-7').contains(document.activeElement)).toBe(true))
  })

  test('카드 우클릭으로도 같은 메뉴가 열린다', async () => {
    const { user } = await open('board')
    await user.pointer({ keys: '[MouseRight]', target: screen.getByTestId('issue-card-7') })
    expect(await screen.findByTestId('row-menu-copy-key')).toHaveTextContent('WP-7')
  })

  test('카드 ⋯ 에 초점을 두고 Space 를 누르면 메뉴가 열린다(WP-1785)', async () => {
    const { user } = await open('board')
    act(() => screen.getByTestId('issue-card-8-menu').focus())
    await user.keyboard(' ')
    expect(await screen.findByTestId('issue-row-menu')).toBeInTheDocument()
  })

  test('카드 자체에 초점을 두고 Space 를 누르면 여전히 집힌다', async () => {
    const { user } = await open('board')
    act(() => screen.getByTestId('issue-card-8').focus())
    await user.keyboard(' ')
    // 드래그 시작 판정 — 안내 live region 은 곧바로 onDragOver 문구로 덮이므로, 원본 카드가 placeholder(opacity 0.4)가 되는 것으로 본다.
    await waitFor(() => expect(screen.getByTestId('issue-card-8')).toHaveStyle({ opacity: '0.4' }))
    await user.keyboard('{Escape}')
  })
})

// 초점 테스트 공용 — 이슈 번호로 행·카드와 그 ⋯ 를 찾는다. 같은 이슈가 여러 묶음에 보이면 moreOf 로 묶음을 좁힌다.
const moreOf = (scope: HTMLElement, n: number) => within(scope).getByRole('button', { name: `${KEY}-${n} 작업 메뉴` })
const row = (n: number) => document.querySelector<HTMLElement>(`[data-menu-origin="${KEY}-${n}"]`)!
const more = (n: number) => moreOf(row(n), n)
const gone = (n: number) => waitFor(() => expect(row(n)).toBeNull())

describe('삭제 뒤 초점(WP-3378)', () => {
  // 8 번도 지울 수 있게 보고자를 나로 바꾼 것.
  const MINE_B = { ...B, reporterId: 1 }

  /** n 번의 ⋯ → 삭제 → 확인. */
  async function remove(user: ScreenUser, n: number, scope: HTMLElement = row(n)) {
    await user.click(moreOf(scope, n))
    await user.click(await screen.findByTestId('row-menu-delete'))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
  }

  test('목록 — ⋯ → 삭제 확정 → 다음 행의 ⋯ 에 초점', async () => {
    const { user } = await open()
    await remove(user, 7)
    await gone(7)
    await waitFor(() => expect(more(8)).toHaveFocus())
  })

  test('목록 — DELETE 응답이 늦어도 행이 사라진 뒤 이웃 행에 초점', async () => {
    const { user, api } = await open()
    const held = gate()
    api.del.hold = held.promise
    await remove(user, 7)
    // 응답 전 — 창이 닫히며 초점은 지울 행의 ⋯ 로 돌아와 있다.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await waitFor(() => expect(more(7)).toHaveFocus())
    held.release()
    await gone(7)
    await waitFor(() => expect(more(8)).toHaveFocus())
  })

  test('목록 — DELETE 가 실패하면 그 행의 ⋯ 에 초점이 남는다', async () => {
    const { user, api } = await open()
    api.del.fail = true
    await remove(user, 7)
    expect(await screen.findByText('이슈 삭제에 실패했습니다')).toBeInTheDocument()
    await waitFor(() => expect(more(7)).toHaveFocus())
  })

  // 못 지웠다고 답해도 행이 빠지면 초점을 잃는 것은 같다 — 결과가 아니라 행이 있는지로 가린다.
  test('목록 — 이미 지워진 이슈라 404 여도 재조회에서 행이 빠지면 이웃 행에 초점', async () => {
    const { user, api } = await open()
    api.del.missing = [7]
    await remove(user, 7)
    await gone(7)
    await waitFor(() => expect(more(8)).toHaveFocus())
  })

  test('목록 — 여러 개를 지울 때 연 행만 404 여도 행이 빠지면 남은 행에 초점', async () => {
    const { user, api } = await open('list&group=none', undefined, [A, MINE_B, C])
    api.del.missing = [7]
    await user.click(screen.getByTestId('select-issue-7'))
    await user.click(screen.getByTestId('select-issue-8'))
    await remove(user, 7)
    await gone(7)
    await gone(8)
    await waitFor(() => expect(more(9)).toHaveFocus())
  })

  test('목록 — 여러 개를 지우면 남은 행에 초점', async () => {
    const { user } = await open('list&group=none', undefined, [A, MINE_B, C])
    await user.click(screen.getByTestId('select-issue-7'))
    await user.click(screen.getByTestId('select-issue-8'))
    await remove(user, 7)
    await gone(7)
    await gone(8)
    await waitFor(() => expect(more(9)).toHaveFocus())
  })

  test('목록 — 유일한 행을 지우면 빈 상태 칸에 초점', async () => {
    const { user } = await open('list&group=none', undefined, [A])
    await remove(user, 7)
    const empty = await screen.findByTestId('empty-no-issues')
    await waitFor(() => expect(empty).toHaveFocus())
  })

  // 8 번은 첫 열의 마지막 — 문서 순서로 다음인 9 번(다른 열)이 아니라 같은 열의 7 번으로 간다.
  test('보드 — 카드를 지우면 같은 열의 카드에 초점', async () => {
    const { user } = await open('board', undefined, [A, MINE_B, C])
    await screen.findByTestId('issue-card-9')
    await remove(user, 8)
    await gone(8)
    await waitFor(() => expect(more(7)).toHaveFocus())
  })

  test('사이클 보기 — 구간의 마지막 행을 지우면 같은 구간의 행에 초점', async () => {
    const api = issueApi(undefined, [A, MINE_B, C])
    Object.assign(api.cycleRows, { '1': [7, 8], null: [9] })
    const { user } = renderProjectScreen(`/projects/${KEY}?view=list&group=cycle`, { handlers: api.handlers })
    await screen.findByTestId('issue-row-8')
    await screen.findByTestId('issue-row-9')
    await remove(user, 8)
    await gone(8)
    await waitFor(() => expect(more(7)).toHaveFocus())
  })
})

describe('상태 변경 뒤 초점(WP-3378)', () => {
  /** n 번의 ⋯ → 상태 → 고른 상태(키보드). 시드 상태 id: 2 진행 중, 3 완료. */
  async function setStatus(user: ScreenUser, n: number, statusId: number) {
    await user.click(more(n))
    await openSubmenu(user, 'row-menu-status')
    ;(await screen.findByTestId(`row-menu-status-${statusId}`)).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByTestId('issue-row-menu')).not.toBeInTheDocument())
  }

  test('목록 — 완료로 바꾼 행이 숨겨지면 다음 행의 ⋯ 에 초점', async () => {
    const { user } = await open()
    await setStatus(user, 7, 3)
    await gone(7)
    await waitFor(() => expect(more(8)).toHaveFocus())
  })

  test('보드 — 완료로 바꾼 카드가 숨겨지면 같은 열의 카드에 초점', async () => {
    const { user } = await open('board')
    await screen.findByTestId('issue-card-9')
    await setStatus(user, 8, 3)
    await gone(8)
    await waitFor(() => expect(more(7)).toHaveFocus())
  })

  test('목록 — 여러 개를 완료로 바꾸면 함께 숨겨진 행을 건너뛰고 남은 행에 초점', async () => {
    const { user } = await open()
    await user.click(screen.getByTestId('select-issue-7'))
    await user.click(screen.getByTestId('select-issue-8'))
    await setStatus(user, 7, 3)
    await gone(7)
    await gone(8)
    await waitFor(() => expect(more(9)).toHaveFocus())
  })

  test.each([
    ['평면', 'list&group=none', 2],
    ['상태 묶음(다른 묶음으로 옮겨 간다)', 'list&group=status', 2],
    ['완료 모두 보기', 'list&group=none&closed=all', 3],
  ] as const)('목록 — 행이 남으면 초점도 그 행의 ⋯ 에 남는다: %s', async (_name, view, statusId) => {
    const { user, api } = await open(view)
    await setStatus(user, 7, statusId)
    await waitFor(() => expect(api.calls).toHaveLength(1))
    expect(await within(row(7)).findByLabelText(`상태: ${statusId === 3 ? '완료' : '진행 중'}`)).toBeInTheDocument()
    await waitFor(() => expect(more(7)).toHaveFocus())
    // 뒤이은 재조회까지 지나도 그대로다.
    await nextFrames()
    expect(more(7)).toHaveFocus()
  })
})

describe('행 메뉴 변경 뒤 초점(WP-3467)', () => {
  const KIM_ASSIGNEE = [{ id: 2, username: 'kim', name: '김개발', kind: 'HUMAN' as const }]
  const IN_EPIC = { projectKey: KEY, number: 10, title: '결제 안정화', type: makeEpicType() }
  /** 같은 필터에 함께 걸리는 세 행(7·8·9) — 한 행이 빠져도 이웃이 남는다. */
  const rows = (over: Parameters<typeof createIssue>[0]) => [A, B, C].map((i) => ({ ...i, status: 'TODO' as const, statusId: 1, priority: 'MID' as const, assignees: [], ...over }))

  /** n 번의 ⋯ → 하위 메뉴 → 항목. */
  async function pick(user: ScreenUser, n: number, menu: string, item: string) {
    await user.click(more(n))
    await openSubmenu(user, `row-menu-${menu}`)
    await user.click(await screen.findByTestId(item))
  }
  const closed = () => waitFor(() => expect(screen.queryByTestId('issue-row-menu')).not.toBeInTheDocument())
  const focused = (n: number) => waitFor(() => expect(more(n)).toHaveFocus())

  // 첫 행이 아니라 가운데 행(8)을 뺀다 — 첫 행을 빼면 「지운 자리·첫 행」으로 가도 통과해 이웃을 적었는지 알 수 없다.
  test('우선순위로 거른 목록 — 우선순위를 바꿔 행이 빠지면 다음 행', async () => {
    const { user } = await open('list&group=none&priority=MID', undefined, rows({}))
    await pick(user, 8, 'priority', 'row-menu-priority-HIGH')
    await gone(8)
    await focused(9)
  })

  test('담당자로 거른 목록 — 담당 해제로 행이 빠지고 메뉴를 Esc 로 닫으면 다음 행', async () => {
    const { user } = await open('list&group=none&assignee=2', undefined, rows({ assignees: KIM_ASSIGNEE }))
    await pick(user, 8, 'assignee', 'row-menu-assignee-2')
    await gone(8)
    await user.keyboard('{Escape}')
    await closed()
    await focused(9)
  })

  test('담당자를 두 번 토글(첫 번째에 행이 빠짐) 뒤 Esc — 다음 행', async () => {
    const { user, api } = await open('list&group=none&assignee=2', undefined, rows({ assignees: KIM_ASSIGNEE }))
    await pick(user, 8, 'assignee', 'row-menu-assignee-2')
    await gone(8)
    await user.click(screen.getByTestId('row-menu-assignee-1'))
    await waitFor(() => expect(api.calls).toHaveLength(2))
    await user.keyboard('{Escape}')
    await closed()
    await focused(9)
  })

  test('AI에게 맡겨 행이 빠지면 다음 행', async () => {
    const { user } = await open('list&group=none&assignee=null', undefined, rows({}))
    await user.click(more(8))
    await user.click(await screen.findByTestId('row-menu-ai'))
    await gone(8)
    await focused(9)
  })

  test('에픽으로 거른 목록 — 에픽을 바꿔 행이 빠지면 다음 행', async () => {
    const { user } = await open('list&group=none&parent=10', undefined, rows({ parent: IN_EPIC }))
    await pick(user, 8, 'epic', 'row-menu-epic-none')
    await gone(8)
    await focused(9)
  })

  // 9 번의 변경만 실패해 남는다 — 고른 행이어도 남아 있으면 바로 다음 행이 초점 자리다(7 번이 아니라).
  test.each([
    ['우선순위', 'list&group=none&priority=MID', 'priority', 'row-menu-priority-HIGH'],
    ['상태', 'list&group=none&statusId=1', 'status', 'row-menu-status-2'],
  ])('일괄 %s — 고른 행 중 바로 다음 행이 남으면 그 행', async (_name, view, menu, item) => {
    const { user, api } = await open(view, undefined, rows({}))
    api.patch.fail = [9]
    await user.click(screen.getByTestId('select-issue-8'))
    await user.click(screen.getByTestId('select-issue-9'))
    await pick(user, 8, menu, item)
    await gone(8)
    await focused(9)
  })

  // 묶음 목록의 일괄 변경은 낙관적 패치가 없다 — 메뉴가 닫혀 그 행의 ⋯ 로 돌아온 뒤, 재조회가 행을 다른 묶음에 새로 그려 초점이 빠진다.
  test.each([
    ['우선순위', 'list&group=priority', 'priority', 'row-menu-priority-HIGH'],
    ['상태', 'list&group=status', 'status', 'row-menu-status-2'],
    ['담당자', 'list&group=assignee', 'assignee', 'row-menu-assignee-1'],
  ])('묶음 목록 일괄 %s — 행이 다른 묶음으로 옮겨 가도 그 행의 ⋯ 에 남는다', async (_name, view, menu, item) => {
    const { user, api } = await open(view)
    await user.click(screen.getByTestId('select-issue-7'))
    await user.click(screen.getByTestId('select-issue-8'))
    const before = row(7)
    const held = gate()
    api.search.hold = held.promise
    await pick(user, 7, menu, item)
    // 재조회 전 — 초점은 옮겨 가기 전 행의 ⋯ 로 돌아와 있다.
    await closed()
    await focused(7)
    expect(row(7)).toBe(before)
    held.release()
    await waitFor(() => expect(before.isConnected).toBe(false))
    await focused(7)
    await nextFrames()
    expect(more(7)).toHaveFocus()
  })

  test('마지막 행이 빠지면 빈 상태 칸', async () => {
    const { user } = await open('list&group=none&priority=MID', undefined, [A])
    await pick(user, 7, 'priority', 'row-menu-priority-HIGH')
    await gone(7)
    // 거른 목록의 빈 상태 — 초점 대상은 빈 상태 컴포넌트를 감싼 칸이다.
    await waitFor(() => expect(screen.getByTestId('empty-filter').parentElement).toHaveFocus())
  })

  test.each([
    ['우선순위', 'priority', 'row-menu-priority-HIGH'],
    ['담당자', 'assignee', 'row-menu-assignee-1'],
  ])('행이 남으면 그 행의 ⋯ 에 남는다: %s', async (_name, menu, item) => {
    const { user, api } = await open()
    await pick(user, 7, menu, item)
    await waitFor(() => expect(api.calls).toHaveLength(1))
    // 담당자 메뉴는 열린 채라 Esc 로 닫는다(우선순위는 이미 닫혔다).
    if (menu === 'assignee') await user.keyboard('{Escape}')
    await closed()
    await focused(7)
    // 뒤이은 재조회까지 지나도 그대로다.
    await nextFrames()
    expect(more(7)).toHaveFocus()
  })
})

describe('보내기 창을 닫은 뒤 초점(WP-3378)', () => {
  afterEach(() => act(() => closeSendToChat()))

  test('행 ⋯ → 채팅·이슈로 보내기 → Esc → 그 행의 ⋯ 에 초점', async () => {
    const { user } = await open()
    // 앱 셸(AppLayout)이 까는 대화상자 호스트 — 화면 테스트에는 셸이 없어 옆에 띄운다.
    server.use(http.get('/api/v1/messaging/channels', () => HttpResponse.json([])))
    renderWithProviders(<SendToChatHost />)
    const more = () => within(screen.getByTestId('issue-row-8').closest('tr')!).getByRole('button', { name: `${KEY}-8 작업 메뉴`, hidden: true })
    await user.click(more())
    await user.click(await screen.findByTestId('row-menu-send-to-chat'))
    await screen.findByTestId('send-to-chat-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('send-to-chat-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(more()).toHaveFocus())
  })
})
