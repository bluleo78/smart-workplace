// 모바일 개인 프로젝트(WP-221) — 페이지 테스트(WP-981).
// 개인 툴바 구성(뷰·에픽 칩 없음, 저장 뷰 조회 없음, 체크리스트/보드 토글), 그룹 시트 선택지, 보드 카드 → 전체 화면 상세,
// 속성 칩 저장(상태 PATCH·라벨/담당자 PUT·라벨 만들기 POST), 제목 편집 Esc 취소·저장은 요청·조건부 렌더라
// e2e/pages/mobile/personal-project.spec.ts 에서 옮겼다. 전체 화면 레이어·토스트 겹침·입력줄 위치·행 폭 같은 기하와 시스템 뒤로가기는 그 E2E 가 지킨다.
// 앱 셸을 보지 않으므로 이슈 목록 화면(ProjectDetailPage)만 renderScreen 으로 띄운다(WP-1002).
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { spyScrollTo } from '@/test/kits/layout'
import { renderMobileRoute } from '@/test/kits/mobile/mobileScreen'
import { ProjectIssuesTab } from '@/test/kits/projects/projectTabs'
import { mockViewport } from '@/test/viewport'

import { createChatMessagePage, createChatThread } from '../../../e2e/factories/chat.factory'
import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { createLabel, toLabelSummary } from '../../../e2e/factories/label.factory'
import { createMember, createProject } from '../../../e2e/factories/project.factory'

mockViewport()

const KEY = 'PME'
const TITLE = '연말정산 증빙서류 정리 및 회사 제출'

/**
 * 개인 프로젝트 + 작업 1건. 쓰기(PATCH 이슈·PUT 라벨·PUT 담당자·POST 라벨)와 저장 뷰 요청을 seen 에 모은다.
 * E2E personal-project.spec 의 stubPersonal 과 같은 구성.
 */
function stubPersonal(opts: { failRecurrence?: boolean; canDelete?: boolean; deleteDelayMs?: number; deleteStatus?: number } = {}) {
  // id 3 — 이관 전에 만든 쉼표 라벨(WP-1386). 대소문자만 다르게 쳐도 이미 있는 라벨로 본다.
  const labels = [createLabel({ id: 1, name: '세금' }), createLabel({ id: 2, name: '긴급' }), createLabel({ id: 3, name: 'Tax,Fee' })]
  const issue = createIssue({ projectKey: KEY, number: 1, title: TITLE, status: 'TODO', labels: [toLabelSummary(labels[0])] })
  const thread = createChatThread()
  const seen = { detailGets: 0, deletes: [] as number[], patches: [] as unknown[], putLabels: [] as unknown[], putAssignees: [] as unknown[], labelPosts: [] as unknown[], putRecurrence: [] as unknown[], savedViews: 0 }
  const handlers = [
    http.get(`/api/v1/projects/${KEY}/saved-views`, () => {
      seen.savedViews++
      return HttpResponse.json([])
    }),
    http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(createProject({ id: 7, key: KEY, name: '개인 작업', type: 'PERSONAL', isDefault: true }))),
    http.get(`/api/v1/projects/${KEY}/issues`, () => HttpResponse.json(createIssueSearchResponse([issue]))),
    http.get(`/api/v1/projects/${KEY}/labels`, () => HttpResponse.json(labels)),
    http.post(`/api/v1/projects/${KEY}/labels`, async ({ request }) => {
      const body = (await request.json()) as { name: string }
      seen.labelPosts.push(body)
      const created = createLabel({ id: 99, name: body.name, colorToken: 'GRAY', viewerCanManage: true })
      labels.push(created)
      return HttpResponse.json(created)
    }),
    http.get(`/api/v1/projects/${KEY}/members`, () => HttpResponse.json([createMember({ userId: 1, name: '양동희' })])),
    http.get(`/api/v1/projects/${KEY}/issues/1`, () => {
      seen.detailGets++
      return HttpResponse.json(createIssueDetail({ summary: issue, body: '영수증은 드라이브 「2026 연말정산」 폴더에 있음', viewerCanDelete: opts.canDelete ?? true }))
    }),
    // 삭제(WP-2036) — 호출 횟수를 기록하고 204.
    http.delete(`/api/v1/projects/${KEY}/issues/1`, async () => {
      seen.deletes.push(1)
      if (opts.deleteDelayMs) await new Promise((r) => setTimeout(r, opts.deleteDelayMs))
      if (opts.deleteStatus) return HttpResponse.json({}, { status: opts.deleteStatus })
      return new HttpResponse(null, { status: 204 })
    }),
    http.patch(`/api/v1/projects/${KEY}/issues/1`, async ({ request }) => {
      seen.patches.push(await request.json())
      return HttpResponse.json(createIssueDetail({ summary: issue }))
    }),
    http.patch(`/api/v1/projects/${KEY}/issues/1/labels`, async ({ request }) => {
      seen.putLabels.push(await request.json())
      return HttpResponse.json([])
    }),
    http.patch(`/api/v1/projects/${KEY}/issues/1/assignees`, async ({ request }) => {
      seen.putAssignees.push(await request.json())
      return HttpResponse.json([])
    }),
    // 반복(WP-989) — 처음엔 없음(204), 저장하면 그 규칙으로 응답한다.
    http.get(`/api/v1/projects/${KEY}/issues/1/recurrence`, () =>
      opts.failRecurrence ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : new HttpResponse(null, { status: 204 }),
    ),
    http.put(`/api/v1/projects/${KEY}/issues/1/recurrence`, async ({ request }) => {
      const body = (await request.json()) as { rrule: string; time: string }
      seen.putRecurrence.push(body)
      return HttpResponse.json({ ...body, enabled: true, nextRunAt: '2026-10-28T23:30:00Z', consecutiveFailures: 0, lastRunAt: null, agentUserId: 9, agentName: '비서' })
    }),
    // 담당 AI 후보(WP-1314) — 내 AI 비서 하나.
    http.get(`/api/v1/projects/${KEY}/issues/1/recurrence/agents`, () =>
      HttpResponse.json([{ id: 9, username: 'my-ai', name: '비서', personalAssistant: true }]),
    ),
    http.get(`/api/v1/projects/${KEY}/issues/1/chat/thread`, () => HttpResponse.json(thread)),
    http.get(`/api/v1/chat/threads/${thread.threadId}/messages`, () => HttpResponse.json(createChatMessagePage([]))),
    ...['watchers', 'attachments', 'drive-links', 'labels'].map((s) => http.get(`/api/v1/projects/${KEY}/issues/1/${s}`, () => HttpResponse.json([]))),
  ]
  return { seen, handlers }
}

/** 작업 상세(?task=1, query 로 더 붙일 수 있다)를 띄운다. */
async function openTask(opts: { failRecurrence?: boolean; query?: string; canDelete?: boolean; deleteDelayMs?: number; deleteStatus?: number } = {}) {
  const p = stubPersonal(opts)
  const view = renderMobileRoute('/projects/:key', <ProjectIssuesTab />, { path: `/projects/${KEY}?task=1${opts.query ?? ''}`, handlers: p.handlers })
  await screen.findByTestId('personal-task-mobile')
  // 칩은 상세 조회가 끝난 뒤 그려진다.
  await screen.findByTestId('mobile-prop-status')
  return { ...view, seen: p.seen }
}

test('개인 툴바 — 뷰·에픽 칩 없이 필터·그룹·검색·체크리스트 토글, 토글하면 보드로, 저장 뷰는 조회하지 않는다', async () => {
  const p = stubPersonal()
  const { user, location } = renderMobileRoute('/projects/:key', <ProjectIssuesTab />, { path: `/projects/${KEY}`, handlers: p.handlers })
  const bar = await screen.findByTestId('mobile-issue-toolbar')
  expect(await screen.findByTestId('personal-checklist')).toBeInTheDocument()
  expect(within(bar).queryByTestId('mobile-chip-view')).not.toBeInTheDocument()
  expect(within(bar).queryByTestId('mobile-chip-epic')).not.toBeInTheDocument()
  // 필터는 툴바 아래 빠른 필터 칩 줄(WP-1020) — 개인은 상태·우선순위만 칩, 나머지는 「더 보기」.
  expect(within(bar).queryByTestId('mobile-chip-filter')).not.toBeInTheDocument()
  expect(screen.getByTestId('mobile-quick-filter-statusId')).toBeInTheDocument()
  expect(screen.getByTestId('mobile-quick-filter-priority')).toBeInTheDocument()
  expect(screen.queryByTestId('mobile-quick-filter-label')).not.toBeInTheDocument()
  expect(screen.getByTestId('mobile-quick-filter-more')).toBeInTheDocument()
  expect(within(bar).getByTestId('mobile-chip-group')).toHaveTextContent('그룹: 없음')
  // 정렬 칩은 없다(WP-1238) — 체크리스트는 서버 checklist 순서라 사용자 정렬과 배타다.
  expect(within(bar).queryByTestId('mobile-chip-sort')).not.toBeInTheDocument()
  // 🔍 버튼은 없고 키워드 칸(제목·키)이 늘 보인다(WP-1355).
  expect(screen.queryByTestId('mobile-search-open')).not.toBeInTheDocument()
  expect(screen.getByTestId('mobile-search-input')).toBeInTheDocument()
  const toggle = within(bar).getByTestId('mobile-view-toggle')
  expect(toggle).toHaveAttribute('aria-label', '보드로 전환')
  await user.click(toggle)
  await waitFor(() => expect(location()).toMatch(/view=board/))
  await waitFor(() => expect(screen.getByTestId('mobile-view-toggle')).toHaveAttribute('aria-label', '체크리스트로 전환'))
  expect(p.seen.savedViews).toBe(0)
})

// WP-2515: 모바일 툴바에서도 결과 건수 안내 영역이 그려진다(첫 진입은 비어 있다).
test('모바일 개인 화면에도 결과 안내 live region 이 있다', async () => {
  const p = stubPersonal()
  renderMobileRoute('/projects/:key', <ProjectIssuesTab />, { path: `/projects/${KEY}`, handlers: p.handlers })
  await screen.findByTestId('mobile-issue-toolbar')
  const region = await screen.findByTestId('issue-result-status')
  expect(region).toHaveAttribute('role', 'status')
  expect(region).toHaveAttribute('aria-live', 'polite')
  expect(region.textContent).toBe('')
})

test('그룹 시트 선택지는 없음·상태·우선순위 세 가지', async () => {
  const p = stubPersonal()
  const { user } = renderMobileRoute('/projects/:key', <ProjectIssuesTab />, { path: `/projects/${KEY}`, handlers: p.handlers })
  await user.click(await screen.findByTestId('mobile-chip-group'))
  const group = await screen.findByTestId('mobile-group-sheet')
  expect(within(group).getAllByRole('option')).toHaveLength(3)
  for (const v of ['none', 'status', 'priority']) expect(within(group).getByTestId(`picker-option-${v}`)).toBeInTheDocument()
})

test('보드 카드를 눌러도 모달 대신 같은 전체 화면 상세가 열린다(칩 순서 = 상태·우선순위·마감·담당자·반복·라벨)', async () => {
  const p = stubPersonal()
  const { user } = renderMobileRoute('/projects/:key', <ProjectIssuesTab />, { path: `/projects/${KEY}?view=board`, handlers: p.handlers })
  const card = await screen.findByTestId('issue-card-1')
  await user.click(within(card).getByRole('link'))
  const layer = await screen.findByTestId('personal-task-mobile')
  expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument()
  expect(await within(layer).findByTestId('personal-task-panel-title')).toHaveTextContent('연말정산')
  const order = [...layer.querySelectorAll('[data-testid^="mobile-prop-"]')]
    .map((e) => e.getAttribute('data-testid'))
    .filter((id) => id !== 'mobile-prop-chips')
  expect(order).toEqual(['mobile-prop-status', 'mobile-prop-priority', 'mobile-prop-due', 'mobile-prop-assignee', 'mobile-prop-recurrence', 'mobile-prop-label'])
  expect(within(layer).getByTestId('mobile-prop-label')).toHaveTextContent('세금')
  expect(await within(layer).findByTestId('mobile-prop-recurrence')).toHaveTextContent('안 함')
})

// WP-989: 실행 일정 조회 실패 — 칩은 「안 함」 대신 실패를 알리고, 눌러도 시트를 열지 않고 다시 조회한다.
test('반복 조회 실패 — 칩이 실패 안내, 누르면 시트 없이 다시 조회', async () => {
  const { user } = await openTask({ failRecurrence: true })
  const chip = await screen.findByRole('button', { name: '실행 일정을 불러오지 못했습니다. 다시 시도' })
  expect(chip).toHaveTextContent('실행 일정을 불러오지 못했습니다')
  expect(chip).not.toHaveTextContent('안 함')
  await waitFor(() => expect(chip).toBeEnabled())
  await user.click(chip)
  expect(screen.queryByTestId('issue-recurrence-sheet')).not.toBeInTheDocument()
})

// WP-989·WP-1314: 「AI 에게 맡기기」 칩 → 시트의 편집기 — 매일 · 07:00 저장 → PUT(담당 AI 포함), 시트가 닫히고 칩이 요약으로 바뀐다.
test('AI 에게 맡기기 칩 → 매일 07:00 저장 → PUT 1회, 칩이 「비서 · ↻ 매일 07:00」', async () => {
  const { user, seen } = await openTask()
  const chip = screen.getByTestId('mobile-prop-recurrence')
  await waitFor(() => expect(chip).toBeEnabled())
  await user.click(chip)
  const sheet = await screen.findByTestId('issue-recurrence-sheet')
  await waitFor(() => expect(within(sheet).getByRole('combobox', { name: '담당 AI' })).toHaveTextContent('비서 (내 AI 비서)'))
  await user.click(within(sheet).getByRole('button', { name: '매일' }))
  const time = within(sheet).getByLabelText('실행 시각 (한국 시간)')
  await user.clear(time)
  await user.type(time, '07:00')
  await user.click(within(sheet).getByRole('button', { name: '저장' }))
  await waitFor(() => expect(seen.putRecurrence).toEqual([{ rrule: 'FREQ=DAILY', time: '07:00', agentUserId: 9, skipHolidays: false }]))
  await waitFor(() => expect(screen.queryByTestId('issue-recurrence-sheet')).not.toBeInTheDocument())
  expect(screen.getByTestId('mobile-prop-recurrence')).toHaveTextContent('비서 · ↻ 매일 07:00')
})

test('상태 칩 → 완료 → PATCH statusId(프로젝트 상태 id)', async () => {
  const { user, seen } = await openTask()
  await user.click(screen.getByTestId('mobile-prop-status'))
  await user.click(within(await screen.findByTestId('issue-status-sheet')).getByTestId('picker-option-3'))
  await waitFor(() => expect(seen.patches).toContainEqual(expect.objectContaining({ statusId: 3 })))
})

test('라벨 칩 — 그대로 닫으면 요청 없음, 바꾸고 완료하면 PUT 1회', async () => {
  const { user, seen } = await openTask()
  await user.click(screen.getByTestId('mobile-prop-label'))
  let sheet = await screen.findByTestId('issue-label-sheet')
  // 라벨은 사람이 아니라 「개」로 센다(WP-499).
  expect(within(sheet).getByText('라벨을 여러 개 고를 수 있습니다.')).toBeInTheDocument()
  await user.click(within(sheet).getByTestId('issue-label-sheet-done'))
  await waitFor(() => expect(screen.queryByTestId('issue-label-sheet')).not.toBeInTheDocument())
  expect(seen.putLabels).toEqual([])

  await user.click(screen.getByTestId('mobile-prop-label'))
  sheet = await screen.findByTestId('issue-label-sheet')
  await user.click(within(sheet).getByTestId('multi-option-2'))
  await user.click(within(sheet).getByTestId('issue-label-sheet-done'))
  await waitFor(() => expect(seen.putLabels).toEqual([{ add: [2], remove: [] }]))
})

test('라벨 시트에서 없는 이름 → 만들기 → POST(GRAY) → 체크된 채 추가 → 완료하면 PATCH 1회(WP-394)', async () => {
  const { user, seen } = await openTask()
  await user.click(screen.getByTestId('mobile-prop-label'))
  const sheet = await screen.findByTestId('issue-label-sheet')
  const search = within(sheet).getByTestId('issue-label-sheet-search')
  // 정확히 같은 이름이 있으면 만들기가 없다.
  await user.type(search, '세금')
  expect(within(sheet).queryByTestId('issue-label-sheet-create')).not.toBeInTheDocument()
  await user.clear(search)
  await user.type(search, '영수증')
  expect(within(sheet).queryByText('결과가 없습니다')).not.toBeInTheDocument()
  expect(await within(sheet).findByTestId('issue-label-sheet-create')).toHaveTextContent('「영수증」 라벨 만들기')
  await user.click(within(sheet).getByTestId('issue-label-sheet-create'))
  await waitFor(() => expect(seen.labelPosts).toEqual([{ name: '영수증', colorToken: 'GRAY' }]))
  await waitFor(() => expect(search).toHaveValue(''))
  expect(await within(sheet).findByTestId('multi-option-99')).toHaveAttribute('aria-selected', 'true')
  await user.click(within(sheet).getByTestId('issue-label-sheet-done'))
  await waitFor(() => expect(seen.putLabels).toEqual([{ add: [99], remove: [] }]))
})

test('라벨 시트에서 쉼표가 든 새 이름은 만들기 대신 오류, 요청 없음(WP-1386)', async () => {
  const { user, seen } = await openTask()
  await user.click(screen.getByTestId('mobile-prop-label'))
  const sheet = await screen.findByTestId('issue-label-sheet')
  const search = within(sheet).getByTestId('issue-label-sheet-search')
  await user.click(search)
  await user.paste('a,b')
  expect(within(sheet).getByTestId('issue-label-sheet-create-error')).toHaveTextContent('라벨 이름에는 쉼표(,)를 쓸 수 없습니다')
  expect(within(sheet).queryByTestId('issue-label-sheet-create')).not.toBeInTheDocument()
  expect(within(sheet).queryByText('결과가 없습니다')).not.toBeInTheDocument()
  // 이미 있는 쉼표 라벨을 대소문자만 다르게 치면 쉼표 오류·만들기 없이 그 라벨이 보인다.
  await user.clear(search)
  await user.paste('tax,fee')
  expect(within(sheet).queryByTestId('issue-label-sheet-create-error')).not.toBeInTheDocument()
  expect(within(sheet).queryByTestId('issue-label-sheet-create')).not.toBeInTheDocument()
  expect(within(sheet).getByTestId('multi-option-3')).toBeInTheDocument()
  await user.click(within(sheet).getByTestId('issue-label-sheet-done'))
  await waitFor(() => expect(screen.queryByTestId('issue-label-sheet')).not.toBeInTheDocument())
  expect(seen.labelPosts).toEqual([])
})

test('담당자 칩 — 그대로 완료하면 요청 없음, 바꾸고 완료하면 PUT 1회', async () => {
  const { user, seen } = await openTask()
  await user.click(screen.getByTestId('mobile-prop-assignee'))
  await user.click(within(await screen.findByTestId('issue-assignee-sheet')).getByTestId('issue-assignee-sheet-done'))
  await waitFor(() => expect(screen.queryByTestId('issue-assignee-sheet')).not.toBeInTheDocument())
  await user.click(screen.getByTestId('mobile-prop-assignee'))
  const sheet = await screen.findByTestId('issue-assignee-sheet')
  await user.click(within(sheet).getByTestId('multi-option-1'))
  await user.click(within(sheet).getByTestId('issue-assignee-sheet-done'))
  await waitFor(() => expect(seen.putAssignees).toHaveLength(1))
})

test('제목 편집 — 하단이 [취소·저장] 바로 바뀌고, Esc 는 편집만 취소(레이어 유지), 저장은 PATCH title 1건', async () => {
  const { user, seen } = await openTask()
  const layer = screen.getByTestId('personal-task-mobile')
  const bottom = within(layer).getByTestId('personal-task-bottom-bar')
  expect(await within(bottom).findByTestId('chat-composer')).toBeInTheDocument()

  await user.click(within(layer).getByTestId('issue-title-edit'))
  expect(await within(bottom).findByTestId('mobile-edit-bar')).toBeInTheDocument()
  // 입력줄은 hidden 속성으로 숨는다(편집 바와 자리를 나눠 쓴다).
  expect(within(bottom).getByTestId('chat-composer')).not.toBeVisible()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(within(layer).queryByTestId('issue-title-input')).not.toBeInTheDocument())
  expect(screen.getByTestId('personal-task-mobile')).toBeInTheDocument()
  await waitFor(() => expect(within(bottom).getByTestId('chat-composer')).toBeVisible())

  await user.click(within(layer).getByTestId('issue-title-edit'))
  const input = await within(layer).findByTestId('issue-title-input')
  await user.clear(input)
  await user.paste('연말정산 서류 제출')
  await user.click(within(bottom).getByTestId('mobile-edit-save'))
  await waitFor(() => expect(seen.patches).toContainEqual(expect.objectContaining({ title: '연말정산 서류 제출' })))
  // Esc 취소 때는 PATCH 가 나가지 않았다 — 저장 1건만.
  expect(seen.patches).toHaveLength(1)
})

// 프로젝트 설정 진입(WP-1362) — 모바일 헤더 메뉴 항목은 「설정」 하나라 ⋯ 없이 헤더에 바로 놓이고(한 항목 인라인, U3-R7),
// 누르면 설정 화면 주소로 간다. 빠른 추가 ＋ 는 그대로 남는다.
test('헤더에 「설정」 링크가 ⋯ 없이 바로 있고, 누르면 /projects/<키>/settings 로 간다', async () => {
  const p = stubPersonal()
  const { user, location } = renderMobileRoute('/projects/:key', <ProjectIssuesTab />, { path: `/projects/${KEY}`, handlers: p.handlers })
  const inline = await screen.findByTestId('mobile-header-inline-action')
  // 개인 프로젝트는 워크플로우를 쓰지 않는다(WP-2638) — 머리줄에 워크플로우 아이콘이 없다.
  expect(screen.queryByRole('link', { name: '워크플로우' })).not.toBeInTheDocument()
  expect(screen.queryByTestId('mobile-header-more')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '빠른 추가' })).toBeInTheDocument()
  const settings = within(inline).getByRole('link', { name: '설정' })
  expect(settings).toHaveAttribute('href', `/projects/${KEY}/settings`)
  await user.click(settings)
  await waitFor(() => expect(location()).toBe(`/projects/${KEY}/settings`))
})

// 채팅으로 이동(WP-1372) — 모바일도 데스크톱과 같은 입구. jsdom 은 레이아웃이 없어 「어느 칸을 스크롤했나」만 본다(spyScrollTo).

// 딥링크(?chat=1)는 채팅 칸으로 스크롤만 하고 지운다 — 터치 기기는 가상 키보드가 화면을 덮으므로 입력칸에 자동 포커스하지 않는다(팀 채팅 드로워와 같은 기준).
test('?task=1&chat=1 → 상세 스크롤 칸을 채팅으로 움직이고 주소에서 chat 이 빠진다(터치라 입력칸 자동 포커스 없음)', async () => {
  const scrolled = spyScrollTo()
  const { location } = await openTask({ query: '&chat=1' })
  const layer = screen.getByTestId('personal-task-mobile')
  await waitFor(() => expect(scrolled).toContain(within(layer).getByTestId('personal-task-scroll')))
  await waitFor(() => expect(location()).toBe(`/projects/${KEY}?task=1`))
  const input = within(within(layer).getByTestId('personal-task-bottom-bar')).getByTestId('chat-composer-input')
  expect(input).not.toHaveFocus()
})

// 상단 바의 채팅 아이콘(팀 이슈 모바일 헤더와 같은 버튼)을 누르면 채팅 칸으로 스크롤하고 하단 줄의 입력칸에 포커스한다.
test('상단 바 채팅 버튼 → 상세 스크롤 칸을 움직이고, 하단 줄 입력칸에 포커스(주소는 그대로)', async () => {
  const scrolled = spyScrollTo()
  const { user, location } = await openTask()
  const layer = screen.getByTestId('personal-task-mobile')
  const bottom = within(layer).getByTestId('personal-task-bottom-bar')
  await within(bottom).findByTestId('chat-composer-input')
  const button = within(layer.querySelector('header')!).getByTestId('issue-chat-open')
  expect(button).toHaveAttribute('aria-label', '채팅 열기')
  await user.click(button)
  await waitFor(() => expect(within(bottom).getByTestId('chat-composer-input')).toHaveFocus())
  expect(scrolled).toContain(within(layer).getByTestId('personal-task-scroll'))
  expect(location()).toBe(`/projects/${KEY}?task=1`)
})

describe('모바일 개인 작업 삭제 (WP-2036)', () => {
  test('작업 삭제 → 확인 → DELETE 1회 → 상세 닫힘·성공 토스트', async () => {
    const { user, seen } = await openTask()
    await user.click(screen.getByRole('button', { name: '작업 삭제' }))
    await user.click(await screen.findByTestId('personal-task-delete-confirm'))
    expect(await screen.findByText('작업을 삭제했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('personal-task-mobile')).not.toBeInTheDocument())
    expect(seen.deletes).toEqual([1])
  })

  // 확인 연타 — 같은 틱에 두 번 눌러도 DELETE 는 한 번만 간다(데스크톱 테스트와 같은 방식).
  test('확인을 같은 틱에 두 번 눌러도 DELETE 는 한 번만 간다', async () => {
    const { user, seen } = await openTask({ deleteDelayMs: 100 })
    await user.click(screen.getByRole('button', { name: '작업 삭제' }))
    const confirm = await screen.findByTestId('personal-task-delete-confirm')
    act(() => {
      confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(await screen.findByText('작업을 삭제했습니다')).toBeInTheDocument()
    expect(seen.deletes).toEqual([1])
  })

  test('취소하면 DELETE 없음·상세 그대로', async () => {
    const { user, seen } = await openTask()
    await user.click(screen.getByRole('button', { name: '작업 삭제' }))
    await user.click(await screen.findByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('personal-task-mobile')).toBeInTheDocument()
    expect(seen.deletes).toEqual([])
  })

  // 삭제 실패 — 오류 토스트, 상세 유지, 확인창 닫힘. 404 면 상세를 다시 조회한다.
  test.each([
    [404, true],
    [500, false],
  ])('DELETE 가 %i 로 실패하면 오류 토스트·상세 유지·확인창 닫힘 (상세 재조회 %s)', async (status, refetch) => {
    const { user, seen } = await openTask({ deleteStatus: status })
    const before = seen.detailGets
    await user.click(screen.getByRole('button', { name: '작업 삭제' }))
    await user.click(await screen.findByTestId('personal-task-delete-confirm'))
    expect(await screen.findByText('작업을 삭제하지 못했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('personal-task-mobile')).toBeInTheDocument()
    expect(seen.deletes).toEqual([1])
    if (refetch) await waitFor(() => expect(seen.detailGets).toBe(before + 1))
    else expect(seen.detailGets).toBe(before)
  })

  test('viewerCanDelete 가 false 면 삭제 단추가 없다', async () => {
    await openTask({ canDelete: false })
    expect(screen.queryByTestId('personal-task-delete')).not.toBeInTheDocument()
  })
})
