// 모바일 이슈 생성 시트(WP-196) — 페이지 테스트(WP-971, WP-981).
// 유효성 오류·버림 확인·칩으로 고른 속성의 POST payload·하위 태스크 전환·✦ AI 제안·개인 프로젝트 칩 구성은
// 브라우저 없이 판정되므로 e2e/pages/mobile/issue-create.spec.ts 에서 옮겼다.
// 한글 IME 꼬리 Enter(WP-331)·시스템 back 으로 닫기·버림 확인·history 표식(WP-222)·키보드로 연 시트와 ⋯ 시트의 포커스 복귀(WP-1432)도 jsdom 으로 옮겼다(WP-2431).
// 전체 화면 크기·자라는 입력칸·칩 줄 스크롤·키보드 위 칩 줄(@layout), 제목 Enter 이동·375px 버림 뒤 포커스 복귀·칩 탭 뒤 포커스 복귀·가로 스와이프(@input)는 E2E 에 남는다.
// 앱 셸을 보지 않으므로 이슈 목록 화면(ProjectDetailPage)만 renderScreen 으로 띄운다(WP-1002).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { hasLiveStateMark } from '@/lib/historyParam'
import { settleHistory } from '@/test/history'
import { fireEnterAfterImeWindow, fireImeTrailingEnter } from '@/test/imeEvents'
import { renderMobileRoute } from '@/test/kits/mobile/mobileScreen'
import { ProjectIssuesTab } from '@/test/kits/projects/projectTabs'
import { editorOf } from '@/test/kits/richEditor'
import { settleAbsence } from '@/test/nextFrames'
import { mockViewport } from '@/test/viewport'

import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { makeEpicType, systemTypes } from '../../../e2e/factories/issueType.factory'
import { createProject } from '../../../e2e/factories/project.factory'

// 휴대폰 폭·터치 포인터 — 「＋」가 전체 화면 생성 시트(MobileIssueCreateSheet)를 연다.
mockViewport()

const KEY = 'WP'

const EPIC = createIssue({ id: 50, number: 50, projectKey: KEY, type: makeEpicType(), title: '결제 개편 에픽' })
const MEMBERS = [
  { userId: 1, name: '양동희', username: 'dh.yang@iacloud.kr', kind: 'HUMAN' },
  { userId: 2, name: '김개발', username: 'dev.kim@iacloud.kr', kind: 'HUMAN' },
]

/** 프로젝트 화면 API — POST 생성 요청 본문은 posts 에 쌓는다. */
function projectApi(key = KEY, project = createProject({ key }), list = [EPIC]) {
  const posts: Record<string, unknown>[] = []
  const handlers = [
    http.get(`/api/v1/projects/${key}`, () => HttpResponse.json(project)),
    http.get(`/api/v1/projects/${key}/types`, () => HttpResponse.json(systemTypes())),
    http.get(`/api/v1/projects/${key}/members`, () => HttpResponse.json(MEMBERS)),
    http.get(`/api/v1/projects/${key}/views`, () => HttpResponse.json([])),
    http.get(`/api/v1/projects/${key}/issues`, () => HttpResponse.json(createIssueSearchResponse(list, null))),
    http.post(`/api/v1/projects/${key}/issues`, async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json(createIssue({ id: 99, number: 99, projectKey: key, title: 'new' }))
    }),
    // 에픽 시트 검색어로 다른 프로젝트 에픽 찾기(WP-1039) — PLAN-3 에픽 하나.
    http.get('/api/v1/issues/lookup', () =>
      HttpResponse.json([{ projectKey: 'PLAN', number: 3, title: '분기 계획', status: 'TODO', type: makeEpicType() }]),
    ),
    http.post(`/api/v1/projects/${key}/issues/ai-classify`, () =>
      HttpResponse.json({ type: 'BUG', priority: 'HIGH', reason: '오류 재현 절차가 있어 버그로 분류', labels: [] }),
    ),
  ]
  return { handlers, posts }
}

/** 목록을 열고 「＋」로 생성 시트를 연다. */
async function openSheet() {
  const api = projectApi()
  const page = renderMobileRoute('/projects/:key', <ProjectIssuesTab />, { path: `/projects/${KEY}`, handlers: api.handlers })
  await page.user.click(await screen.findByTestId('mobile-new-issue'))
  const sheet = await screen.findByTestId('issue-create-sheet')
  return { ...page, api, sheet }
}

describe('모바일 이슈 생성 시트', () => {
  test('설명이 50000자를 넘으면 오류 문구가 보이고 생성 요청은 나가지 않는다', async () => {
    // WP-929: 상한 초과 시 아무 반응 없이 멈추던 회귀 — zod 오류가 설명 아래에 그려지고 POST 는 막힌다.
    const { user, api } = await openSheet()
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '긴 설명' } })
    // 설명 칸은 본문 모드 편집칸(WP-1657) — 편집기에 원문을 넣는다. 오류 id·aria-invalid 는 편집칸에 달린다.
    act(() => {
      editorOf(screen.getByTestId('issue-create-body')).commands.insertContentAt(1, '가'.repeat(50001))
    })
    await user.click(screen.getByTestId('issue-create-submit'))
    expect(await screen.findByText('본문은 50000자 이하여야 합니다')).toHaveAttribute('id', 'issue-create-body-error')
    expect(screen.getByTestId('issue-create-body')).toHaveAttribute('aria-invalid', 'true')
    expect(api.posts).toHaveLength(0)
  })

  test('내용이 있으면 취소·Esc 모두 버림 확인 — 계속 작성은 내용을 지키고, 버리기로 닫힌다', async () => {
    // 작성 중 실수로 닫아 내용을 잃지 않게 하는 확인창 분기(내용 있음) — 취소 버튼과 Esc 가 같은 확인을 거친다.
    const { user } = await openSheet()
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '작성 중' } })
    await user.click(screen.getByTestId('issue-create-cancel'))
    expect(await screen.findByTestId('issue-create-discard-dialog')).toHaveTextContent('작성 중인 내용을 버릴까요?')
    await user.click(screen.getByTestId('issue-create-discard-keep'))
    await waitFor(() => expect(screen.queryByTestId('issue-create-discard-dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('issue-create-sheet')).toBeInTheDocument()
    expect(screen.getByTestId('issue-create-title')).toHaveValue('작성 중')
    await user.keyboard('{Escape}')
    await user.click(await screen.findByTestId('issue-create-discard-confirm'))
    await waitFor(() => expect(screen.queryByTestId('issue-create-sheet')).not.toBeInTheDocument())
  })

  test('비어 있으면 취소는 확인 없이 바로 닫힌다', async () => {
    // 버림 확인 분기의 반대편(내용 없음) — 빈 시트에 확인창을 띄우면 한 번 더 눌러야 해 번거롭다.
    const { user } = await openSheet()
    await user.click(screen.getByTestId('issue-create-cancel'))
    await waitFor(() => expect(screen.queryByTestId('issue-create-sheet')).not.toBeInTheDocument())
    expect(screen.queryByTestId('issue-create-discard-dialog')).not.toBeInTheDocument()
  })

  test('우선순위·담당자·마감·에픽·시작일 칩으로 고른 값이 POST payload 에 실린다', async () => {
    // 칩 시트에서 고른 값 → 칩 라벨 → 생성 요청 본문까지(품질 기준 1). 시트·키보드 포커스 이동은 E2E(@input)가 본다.
    const { user, api } = await openSheet()
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '속성 많은 이슈' } })
    await user.click(screen.getByTestId('create-chip-priority'))
    await user.click(within(await screen.findByTestId('create-priority-sheet')).getByTestId('picker-option-HIGH'))
    await waitFor(() => expect(screen.getByTestId('create-chip-priority')).toHaveTextContent('높음'))
    await user.click(screen.getByTestId('create-chip-assignee'))
    await user.click(await screen.findByTestId('multi-option-2'))
    await user.click(screen.getByTestId('create-assignee-sheet-done'))
    await waitFor(() => expect(screen.getByTestId('create-chip-assignee')).toHaveTextContent('김개발'))
    await user.click(screen.getByTestId('create-chip-due'))
    await user.click(await screen.findByTestId('create-due-sheet-tomorrow'))
    await user.click(screen.getByTestId('create-chip-epic'))
    await user.click(within(await screen.findByTestId('create-epic-sheet')).getByTestId('picker-option-50'))
    await waitFor(() => expect(screen.getByTestId('create-chip-epic')).toHaveTextContent('결제 개편 에픽'))
    // ⋯ → 시작일: 날짜 시트가 떠 있는 동안 제목은 포커스 없음(시트·키보드 동시 금지), 고른 뒤 제목으로 돌아온다.
    const title = screen.getByTestId('issue-create-title')
    title.focus()
    await user.click(screen.getByTestId('create-chip-more'))
    await user.click(await screen.findByTestId('mobile-action-start'))
    await screen.findByTestId('create-start-sheet')
    expect(title).not.toHaveFocus()
    await user.click(await screen.findByTestId('create-start-sheet-today'))
    await waitFor(() => expect(screen.queryByTestId('create-start-sheet')).not.toBeInTheDocument())
    await waitFor(() => expect(title).toHaveFocus())
    await user.click(screen.getByTestId('issue-create-submit'))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect(api.posts[0]).toMatchObject({ title: '속성 많은 이슈', priority: 'HIGH', assigneeIds: [2], parentNumber: 50 })
    expect(api.posts[0].dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(api.posts[0].startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    await waitFor(() => expect(screen.queryByTestId('issue-create-sheet')).not.toBeInTheDocument())
  })

  test('에픽 시트에서 다른 프로젝트 에픽을 찾아 고르면 칩에 키·제목이 보이고 payload 에 parentKey 로 실린다 (WP-1039)', async () => {
    const { user, api } = await openSheet()
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '다른 팀 에픽 하위' } })
    await user.click(screen.getByTestId('create-chip-epic'))
    const sheet = await screen.findByTestId('create-epic-sheet')
    fireEvent.change(within(sheet).getByTestId('create-epic-sheet-search'), { target: { value: '분기' } })
    await user.click(await within(sheet).findByTestId('picker-other-epic-PLAN-3'))
    await waitFor(() => expect(screen.getByTestId('create-chip-epic')).toHaveTextContent('PLAN-3 분기 계획'))
    await user.click(screen.getByTestId('issue-create-submit'))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect(api.posts[0]).toMatchObject({ title: '다른 팀 에픽 하위', parentKey: 'PLAN-3' })
    expect(api.posts[0]).not.toHaveProperty('parentNumber')
  })

  test('에픽을 고른 뒤 유형을 하위 태스크로 바꾸면 에픽은 빠지고 상위 번호 입력이 생겨 payload 에 실린다', async () => {
    // 하위 태스크는 에픽 대신 상위 이슈 번호를 갖는다 — 유형 전환이 에픽 칩을 치우고 parentNumber·typeId 로 보낸다.
    const { user, api } = await openSheet()
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '하위 작업' } })
    await user.click(screen.getByTestId('create-chip-epic'))
    await user.click(await screen.findByTestId('picker-option-50'))
    await user.click(screen.getByTestId('create-chip-type'))
    // systemTypes() 의 SUBTASK = id 5, 라벨 「하위 태스크」.
    await user.click(within(await screen.findByTestId('create-type-sheet')).getByRole('option', { name: '하위 태스크' }))
    await waitFor(() => expect(screen.getByTestId('create-chip-type')).toHaveTextContent('하위 태스크'))
    expect(screen.queryByTestId('create-chip-epic')).not.toBeInTheDocument()
    // ⋯ 를 거치지 않아도 상위 번호 입력이 바로 보인다.
    const parent = screen.getByTestId('create-parent-number')
    fireEvent.change(parent, { target: { value: '7' } })
    await user.click(screen.getByTestId('issue-create-submit'))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect(api.posts[0]).toMatchObject({ parentNumber: 7, typeId: 5 })
  })

  test('✦ AI 제안 — 분류 응답의 유형·우선순위가 칩에 반영되고 이유가 보이며, 제목 포커스는 그대로다', async () => {
    // ai-classify 응답(BUG·HIGH·이유) → 칩 라벨·이유 문구 반영(품질 기준 2).
    const { user } = await openSheet()
    const title = screen.getByTestId('issue-create-title')
    fireEvent.change(title, { target: { value: '결제 버튼 누르면 500 오류' } })
    title.focus()
    await user.click(screen.getByTestId('create-chip-ai'))
    await waitFor(() => expect(screen.getByTestId('create-chip-priority')).toHaveTextContent('높음'))
    expect(screen.getByTestId('create-chip-type')).toHaveTextContent('버그')
    expect(screen.getByTestId('create-ai-reason')).toHaveTextContent('오류 재현 절차가 있어 버그로 분류')
    // ✦ 는 시트를 열지 않으므로 제목 포커스(=키보드)를 빼앗지 않는다.
    expect(title).toHaveFocus()
  })

  test('제목이 없으면 ✦ AI 제안 칩이 비활성이고 사유 안내가 뜨고, 제목을 채우면 사라진다(WP-2729)', async () => {
    // 모바일은 데스크톱 AiClassifyButton 을 쓰지 않으므로 시트 본문에 같은 문구의 안내를 둔다 —
    // 칩 줄(가로 한 줄)은 그대로 두고, 칩 aria-describedby 가 본문 안내를 잇는다.
    const { user } = await openSheet()
    const chip = screen.getByTestId('create-chip-ai')
    expect(chip).toBeDisabled()
    const hint = await screen.findByTestId('create-ai-disabled-reason')
    expect(hint).toHaveTextContent('제목을 입력하면 제안을 받을 수 있습니다')
    expect(chip.getAttribute('aria-describedby')).toBe(hint.id)

    // 제목을 채우면 칩이 켜지고 안내·aria-describedby 가 함께 사라진다.
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '결제 버튼 누르면 500 오류' } })
    await waitFor(() => expect(chip).toBeEnabled())
    expect(screen.queryByTestId('create-ai-disabled-reason')).not.toBeInTheDocument()
    expect(chip).not.toHaveAttribute('aria-describedby')

    // 제안을 받은 뒤 제목을 지워도 안내와 이유 서브텍스트가 겹쳐 뜨지 않는다 — 제목을 비우면 훅이 이유도 지운다(WP-2729·WP-2771).
    await user.click(chip)
    await waitFor(() => expect(screen.getByTestId('create-ai-reason')).toBeInTheDocument())
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '' } })
    await waitFor(() => expect(chip).toBeDisabled())
    expect(screen.queryByTestId('create-ai-reason')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-ai-disabled-reason')).toHaveTextContent('제목을 입력하면 제안을 받을 수 있습니다')

    // 새 제목을 넣어도 옛 이유가 되살아나지 않는다(WP-2771).
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '새 제목' } })
    await waitFor(() => expect(chip).toBeEnabled())
    expect(screen.queryByTestId('create-ai-reason')).not.toBeInTheDocument()
  })
})

describe('모바일 이슈 생성 시트 — 개인 프로젝트', () => {
  test('개인 프로젝트는 유형·에픽 칩이 없다', async () => {
    // 개인 프로젝트는 유형·에픽 개념을 쓰지 않는다 — 프로젝트 type 에 따른 칩 구성 분기.
    const PKEY = 'PME'
    const api = projectApi(PKEY, createProject({ id: 7, key: PKEY, name: '개인 작업', type: 'PERSONAL', isDefault: true }), [])
    const { user } = renderMobileRoute('/projects/:key', <ProjectIssuesTab />, { path: `/projects/${PKEY}`, handlers: api.handlers })
    const header = await screen.findByTestId('page-header')
    // 빈 개인 목록은 본문에도 「빠른 추가」가 있어 머리말의 버튼으로 좁힌다.
    await user.click(await within(header).findByRole('button', { name: '빠른 추가' }))
    await screen.findByTestId('issue-create-sheet')
    expect(screen.getByTestId('create-chip-priority')).toBeInTheDocument()
    expect(screen.queryByTestId('create-chip-type')).not.toBeInTheDocument()
    expect(screen.queryByTestId('create-chip-epic')).not.toBeInTheDocument()
  })
})

// WP-1315: 모바일 시트의 「AI 에게 맡기기」 — 설명 아래 늘 보이는 줄, 맡기면 헤더 주 버튼이 「만들고 지금 실행」, 「만들기만」은 맡기기 칸 아래.
describe('모바일 이슈 생성 시트 — AI 에게 맡기기(WP-1315)', () => {
  /** 개인 프로젝트에서 시트를 연다. agents 로 후보를 바꾸고, agentsGate 를 주면 후보 응답이 그 약속이 풀릴 때까지 멈춘다. */
  async function openPersonal({
    agents = [{ id: 5, username: 'my-ai', name: '도우미', personalAssistant: true }],
    agentsGate,
    admin = true,
  }: { agents?: { id: number; username: string; name: string; personalAssistant: boolean }[]; agentsGate?: Promise<void>; admin?: boolean } = {}) {
    const PKEY = 'PME'
    const api = projectApi(PKEY, createProject({ id: 7, key: PKEY, name: '개인 작업', type: 'PERSONAL', isDefault: true }), [])
    const sent: string[] = []
    const puts: unknown[] = []
    const handlers = [
      http.get(`/api/v1/projects/${PKEY}/recurrence-agents`, async () => {
        if (agentsGate) await agentsGate
        return HttpResponse.json(agents)
      }),
      http.put(`/api/v1/projects/${PKEY}/issues/99/recurrence`, async ({ request }) => {
        sent.push('PUT recurrence')
        puts.push(await request.json())
        return HttpResponse.json({ rrule: 'FREQ=DAILY', time: '09:00', enabled: true, nextRunAt: null, consecutiveFailures: 0, lastRunAt: null, agentUserId: 5, agentName: '도우미' })
      }),
      http.post(`/api/v1/projects/${PKEY}/issues/99/recurrence/test-runs`, () => {
        sent.push('POST test-run')
        return new HttpResponse(null, { status: 202 })
      }),
      ...api.handlers,
    ]
    const page = renderMobileRoute('/projects/:key', <ProjectIssuesTab />, { path: `/projects/${PKEY}`, handlers, auth: { isAdmin: admin } })
    const header = await screen.findByTestId('page-header')
    await page.user.click(await within(header).findByRole('button', { name: '빠른 추가' }))
    const sheet = await screen.findByTestId('issue-create-sheet')
    return { ...page, api, sent, puts, sheet }
  }

  test('줄은 늘 보이고, 맡기면 헤더가 「만들고 지금 실행」 — 「만들기만」은 일정까지만 저장한다', async () => {
    const { user, api, sent, puts, sheet } = await openPersonal()
    const toggle = within(sheet).getByTestId('create-ai-handoff-toggle')
    expect(toggle).toHaveTextContent('AI에게 맡기기')
    expect(toggle).toHaveTextContent('안 함')
    expect(screen.getByTestId('issue-create-submit')).toHaveTextContent('생성')

    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '회의록 정리' } })
    await user.click(toggle)
    await waitFor(() => expect(screen.getByTestId('issue-create-submit')).toHaveTextContent('만들고 지금 실행'))
    await user.click(within(sheet).getByRole('button', { name: '매일' }))
    expect(within(sheet).getByTestId('create-ai-handoff-summary')).toHaveTextContent('내 AI 비서 · ↻ 매일 09:00')

    await user.click(within(sheet).getByTestId('create-only'))
    await waitFor(() => expect(sent).toEqual(['PUT recurrence']))
    expect(api.posts).toHaveLength(1)
    expect(puts).toEqual([{ rrule: 'FREQ=DAILY', time: '09:00', agentUserId: 5, skipHolidays: false }])
  })

  test('헤더의 「만들고 지금 실행」은 일정 저장 뒤 지금 실행까지 보낸다', async () => {
    const { user, sent, sheet } = await openPersonal()
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '회의록 정리' } })
    await user.click(within(sheet).getByTestId('create-ai-handoff-toggle'))
    await waitFor(() => expect(screen.getByTestId('issue-create-submit')).toHaveTextContent('만들고 지금 실행'))
    await user.click(screen.getByTestId('issue-create-submit'))
    await waitFor(() => expect(sent).toEqual(['PUT recurrence', 'POST test-run']))
  })

  test('담당 AI 후보를 받는 동안은 헤더 버튼과 「만들기만」을 잠근다 — 받으면 풀린다', async () => {
    let release = () => {}
    const agentsGate = new Promise<void>((r) => (release = r))
    const { user, api, sheet } = await openPersonal({ agentsGate })
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '회의록 정리' } })
    await user.click(within(sheet).getByTestId('create-ai-handoff-toggle'))

    await waitFor(() => expect(within(sheet).getByTestId('create-ai-handoff-summary')).toHaveTextContent('불러오는 중…'))
    const submit = screen.getByTestId('issue-create-submit')
    expect(submit).toHaveTextContent('만들고 지금 실행')
    expect(submit).toBeDisabled()
    expect(within(sheet).getByTestId('create-only')).toBeDisabled()
    expect(api.posts).toHaveLength(0)

    release()
    await waitFor(() => expect(screen.getByTestId('issue-create-submit')).toBeEnabled())
    expect(within(sheet).getByTestId('create-only')).toBeEnabled()
  })

  test('개인 프로젝트에서 관리자가 아니어도 후보가 없으면 관리자 요청 대신 어시스턴트 안내를 보인다 (WP-2563)', async () => {
    const { user, sheet } = await openPersonal({ agents: [], admin: false })
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '회의록 정리' } })
    await user.click(within(sheet).getByTestId('create-ai-handoff-toggle'))
    // 개인 프로젝트는 관리자 여부와 상관없이 구성원·관리자 요청 문구 없이 어시스턴트 안내(WP-2563).
    const notice = await within(sheet).findByTestId('create-ai-handoff-no-agent')
    expect(notice).toHaveTextContent('내 AI 비서를 만들어 주세요')
    expect(notice).not.toHaveTextContent('관리자')
    expect(notice).not.toHaveTextContent('구성원')
    expect(within(sheet).queryByTestId('create-ai-handoff-no-agent-ask-admin')).toBeNull()
    expect(within(sheet).getByTestId('create-ai-handoff-no-agent-link')).toHaveAttribute('href', '/settings/assistant')
  })

  test('맡길 수 있는 AI 가 없으면 안내를 보이고 헤더는 「생성」 — 「만들기만」은 없다', async () => {
    const { user, sheet } = await openPersonal({ agents: [] })
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '회의록 정리' } })
    await user.click(within(sheet).getByTestId('create-ai-handoff-toggle'))
    expect(await within(sheet).findByTestId('create-ai-handoff-no-agent')).toHaveTextContent('맡길 수 있는 AI가 없습니다')
    // WP-2563: 개인 프로젝트 — 구성원 조건 없이 내 AI 비서 만들기와 어시스턴트 링크(새 탭, 입력 중인 시트를 떠나지 않게).
    const notice = within(sheet).getByTestId('create-ai-handoff-no-agent')
    expect(notice).toHaveTextContent('내 AI 비서를 만들어 주세요')
    expect(notice).not.toHaveTextContent('구성원')
    const link = within(sheet).getByTestId('create-ai-handoff-no-agent-link')
    expect(link).toHaveAttribute('href', '/settings/assistant')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    // jsdom 이 새 탭 이동을 실제 요청으로 흘리지 않게 기본 동작만 막는다(새 탭이라 현재 화면은 그대로여야 한다).
    const stop = (e: Event) => e.preventDefault()
    document.addEventListener('click', stop)
    await user.click(link)
    document.removeEventListener('click', stop)
    expect(screen.getByTestId('issue-create-title')).toHaveValue('회의록 정리')
    expect(screen.getByTestId('issue-create-submit')).toHaveTextContent('생성')
    expect(screen.getByTestId('issue-create-submit')).toBeEnabled()
    expect(within(sheet).queryByTestId('create-only')).toBeNull()
  })

  // WP-2291: 「직접 실행」이면 헤더 단추가 「만들기」 하나 — 「만들기만」 없음, 만들면 맡기기만 저장하고 지금 실행은 보내지 않는다.
  test('직접 실행을 고르면 헤더가 「만들기」이고 「만들기만」이 없다 — 만들면 FREQ=MANUAL 만 저장한다', async () => {
    const { user, sent, puts, sheet } = await openPersonal()
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '회의록 정리' } })
    await user.click(within(sheet).getByTestId('create-ai-handoff-toggle'))
    await waitFor(() => expect(screen.getByTestId('issue-create-submit')).toHaveTextContent('만들고 지금 실행'))
    await user.click(within(sheet).getByRole('button', { name: '직접 실행' }))
    expect(within(sheet).getByTestId('create-ai-handoff-summary')).toHaveTextContent('내 AI 비서 · 직접 실행')
    expect(screen.getByTestId('issue-create-submit')).toHaveTextContent(/^만들기$/)
    expect(within(sheet).queryByTestId('create-only')).toBeNull()

    await user.click(screen.getByTestId('issue-create-submit'))
    await waitFor(() => expect(sent).toEqual(['PUT recurrence']))
    expect(puts).toEqual([{ rrule: 'FREQ=MANUAL', time: '09:00', agentUserId: 5, skipHolidays: false }])
  })
})

// e2e/pages/mobile/issue-create.spec.ts 에서 옮긴 판정(WP-2431) — 브라우저 없이 jsdom(세션 히스토리·합성 키 이벤트)으로 판정된다.
describe('모바일 이슈 생성 시트 — 제목 Enter(한글 IME)', () => {
  test('조합 Enter 와 확정 직후 꼬리 Enter 로는 설명으로 넘어가지 않고, 다음 Enter 에 이동한다 (WP-331)', async () => {
    await openSheet()
    const title = screen.getByTestId('issue-create-title')
    fireEvent.change(title, { target: { value: '결제 오류' } })
    title.focus()
    // macOS Chrome: 조합 Enter(isComposing, 229) → compositionend → 조합 아닌 Enter(13, 꼬리).
    // 세 이벤트의 timeStamp 를 고정한다(1000/1010/1020 — 꼬리 Enter 무시 창 100ms 안) — 부하 큰 CI 에서 실제 시각이 창을 넘어 흔들리지 않게.
    fireImeTrailingEnter(title, '류')
    // 마지막 글자 확정만 — 제목 칸에 머물고 개행도 들어가지 않는다. 설명 칸 포커스 이동은 한 박자 늦게 일어나므로(편집기 focus) 잠깐 기다린 뒤에도 그대로인지 본다(부재 확인).
    await settleAbsence()
    expect(title).toHaveFocus()
    expect(title).toHaveValue('결제 오류')
    // 무시 창을 지난 진짜 Enter(5000)는 설명으로 넘어간다.
    fireEnterAfterImeWindow(title)
    await waitFor(() => expect(screen.getByTestId('issue-create-body')).toHaveFocus())
  })

  test('모바일 키보드처럼 조합을 끝내며 Enter 를 한 번만 보내면 바로 설명으로 이동한다 (WP-331 회귀 방지)', async () => {
    await openSheet()
    const title = screen.getByTestId('issue-create-title')
    fireEvent.change(title, { target: { value: '결제 오류' } })
    title.focus()
    fireEvent.compositionEnd(title, { data: '류' })
    fireEvent.keyDown(title, { key: 'Enter', keyCode: 13 })
    await waitFor(() => expect(screen.getByTestId('issue-create-body')).toHaveFocus())
    expect(title).toHaveValue('결제 오류')
  })
})

// WP-222 — 시트 열림은 history 항목(표식 issueCreate) 하나에 묶여 시스템 back 이 시트를 닫는다(jsdom 세션 히스토리, WP-995).
describe('모바일 이슈 생성 시트 — 시스템 back', () => {
  const back = async () => {
    await settleHistory()
    act(() => window.history.back())
    await settleHistory()
  }

  test('빈 시트에서 시스템 back 하면 시트만 닫히고 페이지는 그대로다', async () => {
    const { location } = await openSheet()
    const path = location()
    await waitFor(() => expect(hasLiveStateMark('issueCreate')).toBe(true))
    await back()
    await waitFor(() => expect(screen.queryByTestId('issue-create-sheet')).not.toBeInTheDocument())
    expect(location()).toBe(path)
    expect(screen.getByTestId('mobile-new-issue')).toBeInTheDocument()
  })

  test('내용이 있으면 back 은 버림 확인 — 계속 작성 후 다시 back, 버리기로 닫힌다', async () => {
    const { user, location } = await openSheet()
    const path = location()
    await waitFor(() => expect(hasLiveStateMark('issueCreate')).toBe(true))
    const title = screen.getByTestId('issue-create-title')
    fireEvent.change(title, { target: { value: '작성 중' } })
    await back()
    const dlg = await screen.findByTestId('issue-create-discard-dialog')
    expect(screen.getByTestId('issue-create-sheet')).toBeInTheDocument()
    await user.click(screen.getByTestId('issue-create-discard-keep'))
    await waitFor(() => expect(dlg).not.toBeInTheDocument())
    expect(screen.getByTestId('issue-create-sheet')).toBeInTheDocument()
    expect(screen.getByTestId('issue-create-title')).toHaveValue('작성 중')
    // 확인창에서 계속 작성해도 표식은 다시 심겨 있어 다음 back 도 시트를 지킨다.
    await waitFor(() => expect(hasLiveStateMark('issueCreate')).toBe(true))
    await back()
    expect(await screen.findByTestId('issue-create-discard-dialog')).toBeInTheDocument()
    await user.click(screen.getByTestId('issue-create-discard-confirm'))
    await waitFor(() => expect(screen.queryByTestId('issue-create-discard-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.queryByTestId('issue-create-sheet')).not.toBeInTheDocument())
    expect(location()).toBe(path)
  })

  test('취소로 닫은 뒤엔 표식이 남지 않아 back 한 번에 이전 페이지로 간다', async () => {
    const { user } = await openSheet()
    // 시트가 열린 동안엔 표식이 있어야 아래 「남지 않음」 단언이 의미가 있다. 표식 = 시트용 history 항목 하나(idx 1).
    await waitFor(() => expect(hasLiveStateMark('issueCreate')).toBe(true))
    expect(window.history.state.idx).toBe(1)
    await user.click(screen.getByTestId('issue-create-cancel'))
    await waitFor(() => expect(screen.queryByTestId('issue-create-sheet')).not.toBeInTheDocument())
    // 표식 항목이 걷혀 처음 항목(idx 0)으로 돌아왔다 — 항목이 남았다면 첫 back 이 헛돌아 이전 페이지로 못 간다.
    await waitFor(() => expect(hasLiveStateMark('issueCreate')).toBe(false))
    await settleHistory()
    expect(window.history.state.idx).toBe(0)
  })
})

// WP-1432 — 헤더 「새 이슈」는 상태로 시트를 열어(DialogTrigger 없음) Radix 가 닫을 때 돌려줄 곳을 몰라 포커스가 body 로 빠졌다.
test('키보드로 연 빈 시트를 Esc·뒤로 가기로 닫으면 포커스가 「새 이슈」로 돌아온다', async () => {
  const { user } = renderMobileRoute('/projects/:key', <ProjectIssuesTab />, { path: `/projects/${KEY}`, handlers: projectApi().handlers })
  const button = await screen.findByTestId('mobile-new-issue')
  act(() => button.focus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByTestId('issue-create-title')).toHaveFocus())
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('issue-create-sheet')).not.toBeInTheDocument())
  await waitFor(() => expect(button).toHaveFocus())

  await settleHistory()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByTestId('issue-create-title')).toHaveFocus())
  await waitFor(() => expect(hasLiveStateMark('issueCreate')).toBe(true))
  await settleHistory()
  act(() => window.history.back())
  await waitFor(() => expect(screen.queryByTestId('issue-create-sheet')).not.toBeInTheDocument())
  await waitFor(() => expect(button).toHaveFocus())
})

test('⋯ 시트를 액션 없이 닫으면 제목 칸으로 포커스가 돌아온다', async () => {
  const { user } = await openSheet()
  const title = screen.getByTestId('issue-create-title')
  fireEvent.change(title, { target: { value: '제목' } })
  title.focus()
  await user.click(screen.getByTestId('create-chip-more'))
  expect(await screen.findByTestId('create-more-sheet')).toBeInTheDocument()
  expect(title).not.toHaveFocus()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('create-more-sheet')).not.toBeInTheDocument())
  await waitFor(() => expect(title).toHaveFocus())
  expect(screen.getByTestId('issue-create-sheet')).toBeInTheDocument()
})
