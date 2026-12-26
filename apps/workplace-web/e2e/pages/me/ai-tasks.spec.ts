// AI 위임 작업(WP-377) — 범위(나와 관련/전체)·빠른 필터 칩·AI 진행 표.
// 조회는 /me/ai-tasks(목록)·/me/ai-tasks/counts(칩 건수) 서버 조건으로 하고, 화면은 서버 순서를 그대로 그린다.
// 무소식 툴팁·범위/빠른 필터 칩 → URL·요청·칩 건수·완료 칩 배지 톤·빈/조건 빈 상태·필터 지우기·「AI 배정하기」 이동·
// 첫 페이지 실패·다음 페이지 이어 붙이기·에픽/프로젝트 묶음 구조·다음 회차 대기는 src/pages/me/aiTasksPage.test.tsx(vitest 화면 테스트)가 지킨다.
// 여기에는 대표 행 구조·AI별 보기(@wiring), 다시 시도 초점·⋯ 메뉴 키보드 초점 복귀(@input), 헤더 정렬·표 넘침·좁은 폭 접기·들여쓰기·글자 크기(@layout)만 둔다.
import type { Page } from '@playwright/test'

import { expect, test } from '../../fixtures/auth.fixture'
import { mockApi } from '../../fixtures/api-mock'
import { agentWorker as agent, createAgentWork, createAiTaskCounts, minutesAgo } from '../../factories/agentWork.factory'
import { createAiAgentsResponse, createAiAgentStatus, createAiAgentWork } from '../../factories/aiAgent.factory'
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory'
import { GROUPED_ROWS } from '../../fixtures/ai-tasks-groups'
import { expectHeaderBottomAt56, expectInside, expectStartAligned } from '../../fixtures/layout'
import { nextFrame } from '../../fixtures/wait'
import type { IssueResponse } from '../../../src/types/issue'
import type { UserSummary } from '../../../src/types/user'

const human: UserSummary = { id: 1, username: 'kim', name: '김사람', kind: 'HUMAN' }

const LIST = '/api/v1/me/ai-tasks'
const COUNTS = '/api/v1/me/ai-tasks/counts'
const STALE_TOOLTIP = '2시간 넘게 보고가 없습니다'

// 서버가 급한 순으로 준 행 — 화면은 이 순서를 그대로 그린다(클라이언트 재정렬 금지).
// 마지막 보고 시각은 relTime 버킷 경계(분·시간)를 피한 값으로 둔다(느린 실행에도 표기가 안 바뀌게).
const ROWS: IssueResponse[] = [
  createIssue({
    id: 412, number: 412, title: '로그인 실패 시 재시도 제한', status: 'IN_PROGRESS', priority: 'HIGH', assignees: [agent, human],
    agentWork: [
      createAgentWork({ worker: agent, state: 'INPUT_REQUIRED', note: '잠금 시간을 5분/30분 중 어느 쪽으로 할까요?', updatedAt: minutesAgo(90) }),
      createAgentWork({ worker: human, state: 'WORKING', updatedAt: minutesAgo(10) }),
    ],
  }),
  // 인증 필요 — 답변 필요 다음(서버 순서: 답변 → 인증 → 검토)
  createIssue({
    id: 416, number: 416, title: 'GitHub 연동 권한 확인', status: 'IN_PROGRESS', assignees: [agent],
    agentWork: [createAgentWork({ state: 'AUTH_REQUIRED', note: 'GitHub 토큰 권한이 필요해요', updatedAt: minutesAgo(40) })],
  }),
  createIssue({
    id: 415, number: 415, title: '이슈 목록 CSV 내보내기', status: 'IN_PROGRESS', assignees: [agent],
    agentWork: [createAgentWork({ state: 'REVIEW', note: 'PR #512 올렸어요 — 리뷰 부탁드려요', progress: 100 })],
  }),
  createIssue({
    id: 377, number: 377, title: 'AI 도구 작업 기록 표시', status: 'IN_PROGRESS', assignees: [human],
    agentWork: [createAgentWork({ worker: human, state: 'WORKING', note: 'MCP 헤더 처리 중', stepsDone: 3, stepsTotal: 5 })],
  }),
  createIssue({
    id: 380, number: 380, title: '알림 설정 화면 다크모드 대비', status: 'IN_PROGRESS', assignees: [human],
    agentWork: [createAgentWork({ worker: human, state: 'WORKING', updatedAt: minutesAgo(190), stale: true })],
  }),
  // 작업 예정 — 외부 AI 가 담당자로 들어왔지만 아직 도구를 모르는 행(tool null)
  createIssue({
    id: 420, number: 420, title: '검색 인덱스 재생성', status: 'TODO', assignees: [agent],
    agentWork: [createAgentWork({ state: 'SUBMITTED', tool: null, updatedAt: minutesAgo(15) })],
  }),
  // 진행 중 작업 없음 + AI 담당 + 할 일 → 시작 전
  createIssue({ id: 418, number: 418, title: '위키 내보내기 PDF 여백', status: 'TODO', assignees: [agent] }),
]

/** 목록·건수를 모킹하고 두 요청을 캡처한다. */
async function setup(page: Page, items: IssueResponse[] = ROWS, counts = createAiTaskCounts({ all: 6, inputRequired: 7, review: 1, blocked: 3, working: 2 })) {
  const list = await mockApi(page, 'GET', LIST, createIssueSearchResponse(items), { capture: true })
  const cnt = await mockApi(page, 'GET', COUNTS, counts, { capture: true })
  return { list, cnt }
}

test('행에 AI 진행·최근 보고·진행률·담당자·에이전트 유형·마지막 보고를 서버 순서대로 보인다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
  await setup(page)
  await page.goto('/me/ai-tasks')

  // 서버 순서 그대로 — 답변 필요(412) → 인증 필요(416) → 검토 필요(415) → 작업 중 → 작업 예정(420) → 시작 전(418).
  await expect(page.getByTestId('ai-row-418')).toBeVisible()
  const ids = await page.locator('[data-testid^="ai-row-"]').evaluateAll(
    (els) => els.map((e) => e.getAttribute('data-testid')).filter((t) => /^ai-row-\d+$/.test(t ?? '')),
  )
  expect(ids).toEqual(['ai-row-412', 'ai-row-416', 'ai-row-415', 'ai-row-377', 'ai-row-380', 'ai-row-420', 'ai-row-418'])

  await expect(page.getByTestId('ai-row-412-state')).toContainText('답변 필요')
  await expect(page.getByTestId('ai-row-416-state')).toContainText('인증 필요')
  await expect(page.getByTestId('ai-row-415-state')).toContainText('검토 필요')
  await expect(page.getByTestId('ai-row-377-state')).toContainText('작업 중')
  await expect(page.getByTestId('ai-row-418-state')).toContainText('시작 전')
  await expect(page.getByTestId('ai-row-420-state')).toHaveText('작업 예정')

  // 최근 보고 — 한 줄 말줄임 + 마우스 올리면 전체(title).
  const note = page.getByTestId('ai-row-412-note')
  await expect(note).toHaveText('잠금 시간을 5분/30분 중 어느 쪽으로 할까요?')
  await expect(note).toHaveAttribute('title', '잠금 시간을 5분/30분 중 어느 쪽으로 할까요?')
  await expect(page.getByTestId('ai-row-380-note')).toHaveText('—')

  // 진행률 — 단계가 있으면 3/5, progress 만 있으면 퍼센트, 없으면 —.
  await expect(page.getByTestId('ai-row-377-progress')).toContainText('3/5')
  await expect(page.getByTestId('ai-row-415-progress')).toContainText('100%')
  await expect(page.getByTestId('ai-row-412-progress')).toHaveText('—')

  // 에이전트 유형 — claude-code → Claude Code. 작업이 없는 행은 —.
  await expect(page.getByTestId('ai-row-412-tool')).toHaveText('Claude Code')
  await expect(page.getByTestId('ai-row-418').getByTestId('ai-row-418-tool')).toHaveCount(0)
  // 작업 예정(SUBMITTED, 도구 null) 행은 에이전트 유형 칸이 — 이고 null 글자는 없다. 열 순서상 에이전트 유형은 9번째 칸.
  await expect(page.getByTestId('ai-row-420-tool')).toHaveCount(0)
  await expect(page.getByTestId('ai-row-420').locator('td').nth(8)).toHaveText('—')
  await expect(page.getByTestId('ai-row-420')).not.toContainText('null')
  // 작업 예정은 보고가 없어 마지막 보고 칸도 —(10번째 칸). 시각 표기가 없다.
  await expect(page.getByTestId('ai-row-420-last')).toHaveCount(0)
  await expect(page.getByTestId('ai-row-420').locator('td').nth(9)).toHaveText('—')

  // 마지막 보고 — 상대 시각(90분 전 → 1시간 전).
  await expect(page.getByTestId('ai-row-412-last')).toHaveText('1시간 전')
  await expect(page.getByTestId('ai-row-412-last')).not.toHaveAttribute('title', STALE_TOOLTIP)

  // 담당자 — 대표 작업 작업자 아바타(AI 는 에이전트 표식) + 진행 중 작업이 2건이면 +1.
  const row = page.getByTestId('ai-row-412')
  await expect(row.getByTestId(`user-avatar-${agent.id}`)).toBeVisible()
  await expect(row.getByTestId(`user-avatar-${agent.id}-agent-marker`)).toBeVisible()
  await expect(row.getByTestId(`user-avatar-${human.id}`)).toHaveCount(0)
  await expect(row).toContainText('+1')
  // 시작 전 행은 작업자가 없어 첫 AI 담당자.
  await expect(page.getByTestId('ai-row-418').getByTestId(`user-avatar-${agent.id}`)).toBeVisible()

  // 제목은 이슈 상세 링크.
  await expect(row.getByRole('link', { name: '로그인 실패 시 재시도 제한' })).toHaveAttribute('href', '/projects/WP/issues/412')

  // 답변 필요 칩은 바로 그 이슈 챗으로 이동하는 링크(클릭 한 번으로 질문에 답하러 간다). 인증/검토 필요 칩은 이동 없음(아직 답변 전용으로만 연결).
  await expect(page.getByTestId('ai-row-412-state')).toHaveAttribute('href', '/projects/WP/issues/412?chat=1')
  await expect(page.getByTestId('ai-row-416-state')).not.toHaveAttribute('href', /.+/)
  await expect(page.getByTestId('ai-row-415-state')).not.toHaveAttribute('href', /.+/)
})

// WP-893: 다시 시도로 부르는 동안 안내가 「불러오는 중」으로 바뀌면 초점이 body 로 빠진다 — 안내·버튼이 남아(aria-disabled) 초점을 지킨다.
test('첫 페이지 실패 뒤 다시 시도 — 부르는 동안·다시 실패해도 초점이 다시 시도에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  let failing = true
  let release: () => void = () => {}
  let held: Promise<void> = Promise.resolve()
  await mockApi(page, 'GET', COUNTS, createAiTaskCounts())
  await page.route(
    (url) => url.pathname === LIST,
    async (route) => {
      await held
      return failing
        ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'boom' }) })
        : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createIssueSearchResponse(ROWS)) })
    },
  )
  await page.goto('/me/ai-tasks')
  const retry = page.getByTestId('ai-tasks-error-retry')
  await retry.focus()

  // 다시 부르는 중 — 안내와 버튼이 그대로, 버튼은 잠김 표시만.
  held = new Promise<void>((r) => (release = r))
  await page.keyboard.press('Enter')
  await expect(retry).toHaveAttribute('aria-disabled', 'true')
  await expect(retry).toBeFocused()
  await expect(page.locator('[aria-busy="true"][data-testid="list-loading-skeleton"]')).toHaveCount(0)

  // 다시 실패 — 초점은 여전히 다시 시도.
  release()
  await expect(retry).not.toHaveAttribute('aria-disabled')
  await expect(retry).toBeFocused()

  failing = false
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('ai-row-412')).toBeVisible()
  await expect(page.getByTestId('ai-tasks-error')).toHaveCount(0)
})

// 페이지 레이아웃 — 헤더 바 안 h1·하단 56px·툴바와 같은 시작선, 표가 가로로 넘치지 않음(1280 포함 넓은 화면).
// 1440 은 아래 「좁은 폭 접기 @1440px」 테스트가 같은 화면의 표 넘침까지 잰다 — 양 끝(1280·2560)만 돌린다.
for (const width of [1280, 2560]) {
  test.describe(`AI 위임 작업 레이아웃 @${width}px`, { tag: '@layout' }, () => {
    test.use({ viewport: { width, height: 1000 } })

    test('제목은 헤더 바 안 h1, 툴바와 같은 x, 표 가로 넘침 없음', async ({ authenticatedPage: page }) => {
      await setup(page)
      await page.goto('/me/ai-tasks')
      const header = page.getByTestId('page-header')
      const title = header.getByRole('heading', { level: 1, name: 'AI 위임 작업' })
      await expect(title).toBeVisible()
      await expect(page.getByRole('heading', { level: 1, name: 'AI 위임 작업' })).toHaveCount(1)
      await expectHeaderBottomAt56(header)
      await expectStartAligned(title, page.getByTestId('ai-tasks-toolbar'))

      await expect(page.getByTestId('ai-row-412')).toBeVisible()
      const table = page.getByTestId('ai-tasks-table')
      const { scrollWidth, clientWidth } = await table.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }))
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    })
  })
}

// 에픽 묶음(WP-375) — 하위 행 제목 칸이 들여쓰기(20px)된다(계산된 패딩은 브라우저만 잰다). 머리·하위 행 구조는 vitest.
test('에픽 묶음 하위 행 제목 칸이 20px 들여쓰기된다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await setup(page, GROUPED_ROWS)
  await page.goto('/me/ai-tasks')
  const titleCell = page.getByTestId('ai-row-413').locator('td').nth(3).locator('div').first()
  await expect(titleCell).toHaveCSS('padding-left', '20px')
})

// 키·부모 제목 문구는 vitest — 여기서는 「에픽 없음」 묶음(WP-1211)에 들여쓴 행의 부모 제목이 폭 0 으로 숨지 않는지만 잰다.
test('「에픽 없음」 묶음 행의 부모 칩 제목이 폭 0 으로 숨지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await setup(page, GROUPED_ROWS)
  await page.goto('/me/ai-tasks')
  await expect(page.getByTestId('issue-row-431-parent')).toContainText('WP-377')
  // 1280 에서도 키 뒤에 부모 제목이 폭 0 으로 숨지 않고 앞 글자가 말줄임으로 보인다(제목 칸이 칩 몫을 남긴다).
  const parentTitle = page.getByTestId('issue-row-431-parent').locator('span').last()
  expect((await parentTitle.boundingBox())!.width).toBeGreaterThan(12)
  // 1440 부터는 최근 보고 칸이 넓어진다(WP-450) — 그래도 부모 제목 몫이 남는다.
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(async () => (await parentTitle.boundingBox())!.width).toBeGreaterThan(12)
})

// WP-917: 좁은 폭 접기 — 표 래퍼(@container) 폭에 따라 에이전트 유형(60.25rem 미만) → 진행률(53.25rem 미만) 순으로 숨기고
// 제목 칸 15rem(가장 좁은 3단계는 14.5rem)을 지킨다. 1024 미만은 모바일 목록이라 표 단언은 1024px 이상에서만 한다.
const PROGRESS_ROW = createIssue({
  id: 440, number: 440, title: '대시보드 위젯 드래그 정렬', status: 'IN_PROGRESS', assignees: [agent],
  agentWork: [createAgentWork({ worker: agent, state: 'WORKING', note: '드래그 핸들 구현 중', progress: 64 })],
})
const REM = 16

/** 보이는(display≠none) 헤더 셀 텍스트 — sr-only 칸은 빈 글자로 센다. */
async function visibleHeads(page: Page) {
  return page.getByTestId('ai-tasks-table').locator('thead th').evaluateAll((els) =>
    els.filter((e) => getComputedStyle(e).display !== 'none').map((e) => (e.textContent ?? '').trim()))
}

/** 행의 보이는 칸 수 — colSpan 을 반영한다(에픽 머리 줄의 앞 4칸 합침). */
async function visibleCellCount(page: Page, testId: string) {
  return page.getByTestId(testId).locator('td').evaluateAll((els) =>
    els.filter((e) => getComputedStyle(e).display !== 'none').reduce((n, e) => n + (e as HTMLTableCellElement).colSpan, 0))
}

async function tableWidth(page: Page) {
  return page.getByTestId('ai-tasks-table').evaluate((el) => el.getBoundingClientRect().width)
}

test.describe('AI 위임 작업 좁은 폭 접기 @1440px', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('1440에서 10개 헤더가 모두 보이고 표가 넘치지 않으며, 앱 레일을 펼쳐도 제목 칸이 240px 이상', async ({ authenticatedPage: page }) => {
    await setup(page, [...ROWS, PROGRESS_ROW])
    await page.goto('/me/ai-tasks')
    await expect(page.getByTestId('ai-row-440')).toBeVisible()
    // 1280·2560 루프와 같은 틀 판정 — 제목은 헤더 바 안 h1, 하단 56px, 툴바와 같은 시작선.
    const header = page.getByTestId('page-header')
    const title = header.getByRole('heading', { level: 1, name: 'AI 위임 작업' })
    await expect(title).toBeVisible()
    await expectHeaderBottomAt56(header)
    await expectStartAligned(title, page.getByTestId('ai-tasks-toolbar'))
    const heads = await visibleHeads(page)
    expect(heads).toHaveLength(10)
    expect(heads).toEqual(expect.arrayContaining(['ID', '제목', 'AI 진행', '최근 보고', '진행률', '담당자', '에이전트 유형', '마지막 보고']))
    // 넓은 폭 — 진행률은 제 칸, AI 진행 배지는 suffix 없이.
    await expect(page.getByTestId('ai-row-440-state')).toBeVisible()
    await expect(page.getByTestId('ai-row-440-state')).toContainText('작업 중')
    await expect(page.getByTestId('ai-row-440-state')).not.toContainText('%')
    await expect(page.getByTestId('ai-row-440-state-compact')).toBeHidden()
    // 표·문서가 가로로 넘치지 않는다(1440 에서 따로 돌리던 레이아웃 판정을 여기서 함께).
    const { scrollWidth, clientWidth } = await page.getByTestId('ai-tasks-table').evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }))
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440)

    await page.getByTestId('rail-toggle').click()
    await expect(page.getByTestId('rail-collapse')).toBeVisible()
    await expect.poll(async () => (await page.getByTestId('ai-row-412').locator('td').nth(3).boundingBox())!.width).toBeGreaterThanOrEqual(240)
  })
})

test.describe('AI 위임 작업 좁은 폭 접기 @1280px', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1280, height: 800 } })
  test('1280에서도 에이전트 유형·진행률 헤더가 보인다', async ({ authenticatedPage: page }) => {
    await setup(page, [...ROWS, PROGRESS_ROW])
    await page.goto('/me/ai-tasks')
    await expect(page.getByTestId('ai-row-440')).toBeVisible()
    const heads = await visibleHeads(page)
    expect(heads).toContain('에이전트 유형')
    expect(heads).toContain('진행률')
  })
})

test.describe('AI 위임 작업 좁은 폭 접기 @1024px', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1024, height: 800 } })

  // 1024 기본 배치(레일 접힘·목록 224px)의 표 폭은 712px — 3단계(최근 보고 4.5rem)까지 접어 제목 14.5rem(232px)을 지킨다.
  // 240 → 232: 「AI 오프라인」이 잘리지 않게 0.75rem 을 「마지막 보고」 칸에 넘겼다(WP-3544).
  // 같은 ROWS + PROGRESS_ROW 화면이라 제목 칸 폭·에이전트 유형 숨김·진행률 합침을 한 번 띄워 함께 본다.
  test('1024에서 제목 칸이 232px 이상이고 에이전트 유형은 숨어 담당자 툴팁에 있으며 진행률은 AI 진행 배지에 합쳐진다', async ({ authenticatedPage: page }) => {
    await setup(page, [...ROWS, PROGRESS_ROW])
    await page.goto('/me/ai-tasks')
    await expect(page.getByTestId('ai-row-412')).toBeVisible()
    const box = (await page.getByTestId('ai-row-412').locator('td').nth(3).boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(232)
    // 줄어든 최근 보고는 한 줄 말줄임 + 전체는 title.
    const note = page.getByTestId('ai-row-412-note')
    await expect(note).toHaveCSS('text-overflow', 'ellipsis')
    await expect(note).toHaveAttribute('title', '잠금 시간을 5분/30분 중 어느 쪽으로 할까요?')

    // 에이전트 유형이 숨고 담당자 툴팁에 유형이 있다.
    expect(await visibleHeads(page)).not.toContain('에이전트 유형')
    await expect(page.getByTestId('ai-row-412-tool')).toBeHidden()
    await expect(page.getByTestId('ai-row-412-assignee')).toHaveAttribute('title', `${agent.name} (에이전트) · Claude Code`)
    // 도구를 모르는 행(작업 예정)은 이름만.
    await expect(page.getByTestId('ai-row-420-assignee')).toHaveAttribute('title', `${agent.name} (에이전트)`)

    // 좁으면 진행률이 AI 진행 배지에 합쳐진다.
    await expect(page.getByTestId('ai-row-440')).toBeVisible()
    if ((await tableWidth(page)) < 53.25 * REM) {
      await expect(page.getByTestId('ai-row-440-state-compact')).toBeVisible()
      await expect(page.getByTestId('ai-row-440-state-compact')).toContainText('작업 중 64%')
      await expect(page.getByTestId('ai-row-440-state')).toBeHidden()
      expect(await visibleHeads(page)).not.toContain('진행률')
      // 진행 정보가 없는 행은 좁은 배지에도 suffix 가 없다.
      await expect(page.getByTestId('ai-row-416-state-compact')).toContainText('인증 필요')
      await expect(page.getByTestId('ai-row-416-state-compact')).not.toContainText('%')
      // 가장 긴 합친 배지(「검토 필요 100%」)도 AI 진행 칸 밖(최근 보고 칸)으로 넘치지 않는다.
      await expect(page.getByTestId('ai-row-415-state-compact')).toContainText('검토 필요 100%')
      const badge = (await page.getByTestId('ai-row-415-state-compact').boundingBox())!
      const cell = (await page.getByTestId('ai-row-415').locator('td').nth(4).boundingBox())!
      expect(badge.x + badge.width).toBeLessThanOrEqual(cell.x + cell.width)
    } else {
      await expect(page.getByTestId('ai-row-440-state')).toBeVisible()
      await expect(page.getByTestId('ai-row-440-state-compact')).toBeHidden()
      expect(await visibleHeads(page)).toContain('진행률')
    }
  })

  // 같은 GROUPED_ROWS 화면 — 에픽 머리 줄 칸 수는 레일이 접힌 상태에서 재고, 그다음 레일을 펼쳐 하위 행 제목 말줄임을 본다.
  // (레일을 펼치면 표가 좁아져 보이는 헤더 수가 달라지므로 칸 수 판정이 먼저다.)
  test('1024에서 에픽 머리 줄의 보이는 칸 수가 헤더 수와 같고, 레일을 펼쳐도 묶음 하위 행 제목은 칸 안에서 말줄임된다', async ({ authenticatedPage: page }) => {
    await setup(page, GROUPED_ROWS)
    await page.goto('/me/ai-tasks')
    await expect(page.getByTestId('ai-epic-412')).toBeVisible()
    const heads = (await visibleHeads(page)).length
    expect(heads).toBeLessThan(10)
    expect(await visibleCellCount(page, 'ai-epic-412')).toBe(heads) // 에픽 자신 AI 작업이 있는 머리
    expect(await visibleCellCount(page, 'ai-epic-420')).toBe(heads) // AI 칸이 빈 머리
    expect(await visibleCellCount(page, 'ai-row-413')).toBe(heads)

    await page.getByTestId('rail-toggle').click()
    await expect(page.getByTestId('rail-collapse')).toBeVisible()
    const link = page.getByTestId('ai-row-413').getByRole('link', { name: '결제 실패 재시도 정책' })
    const cell = page.getByTestId('ai-row-413').locator('td').nth(3)
    await expect.poll(async () => {
      const l = (await link.boundingBox())!
      const c = (await cell.boundingBox())!
      return l.x + l.width <= c.x + c.width + 0.5 // 링크가 제목 칸 안(옆 AI 진행 칸을 덮지 않음)
    }).toBe(true)
    const m = await link.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, to: getComputedStyle(el).textOverflow }))
    if (m.sw > m.cw) expect(m.to).toBe('ellipsis')
  })
})

// WP-3544: 「마지막 보고」 칸(아이콘 + 「AI 오프라인」 + 32px ⋯)이 좁으면 경고 글이 「AI 오프라…」로 잘려 까닭을 읽을 수 없다.
// 일반 행과 에픽 머리 줄은 같은 칸을 쓰므로 둘 다 잰다.
// 1024(3단계)·1150(진행률 숨김)·1230(에이전트 유형 숨김)·1280·1440·1920(가장 넓은 단계) — 접기 단계마다 하나 이상 잰다.
const OFFLINE_ROW = createIssue({
  id: 450, number: 450, title: '담당 AI 연결이 끊긴 작업', status: 'IN_PROGRESS', assignees: [agent],
  agentWork: [createAgentWork({ worker: agent, state: 'WORKING', workerOffline: true })],
})
// 에픽 자신의 AI 작업이 있는 머리(412)만 오프라인으로 바꾼 묶음 데이터.
const OFFLINE_EPIC_ROWS = GROUPED_ROWS.map((r) =>
  r.id === 412 ? { ...r, agentWork: r.agentWork!.map((a) => ({ ...a, workerOffline: true })) } : r)

test('마지막 보고 칸의 「AI 오프라인」이 데스크톱 모든 폭에서 잘리지 않는다(WP-3544)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await setup(page, [OFFLINE_ROW, ...OFFLINE_EPIC_ROWS])
  await page.goto('/me/ai-tasks')
  // [칸 안 testid 접두, 칸을 가진 tr] — 에픽 머리 줄은 tr 이 ai-epic-412, 칸 안 testid 는 ai-row-412 다.
  const rows = [['ai-row-450', 'ai-row-450'], ['ai-row-412', 'ai-epic-412']]
  for (const width of [1024, 1150, 1230, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [tid, tr] of rows) {
      const text = page.getByTestId(`${tid}-last`).getByText('AI 오프라인', { exact: true })
      await expect(text).toBeVisible()
      await expect.poll(() => text.evaluate((el) => el.scrollWidth - el.clientWidth), { message: `${tid} @${width}` }).toBeLessThanOrEqual(0)
      // ⋯ 단추는 칸 안에 남는다.
      await expectInside(page.getByTestId(`${tid}-more`), page.getByTestId(tr).locator('td').last(), 0.5)
    }
  }
})

test('헤더 셀은 text-xs·font-normal', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await setup(page)
  await page.goto('/me/ai-tasks')
  await expect(page.getByTestId('ai-row-412')).toBeVisible()
  const styles = await page.getByTestId('ai-tasks-table').locator('thead th').evaluateAll((els) =>
    els.map((e) => ({ weight: getComputedStyle(e).fontWeight, size: getComputedStyle(e).fontSize })))
  for (const s of styles) expect(s).toEqual({ weight: '400', size: '12px' })
})

// AI별 보기(WP-1201) — 그 보기의 @wiring 1건: 보기 전환 → /me/ai-agents(scope=MINE) → AI 한 줄.
// 같은 주소(/me/ai-tasks?view=agents)지만 목록 API·표가 아니라 AI 현황 API·AI 카드라 라우트 → API → 화면 배선이 따로 있어 별도 화면으로 센다.
// 행 내용·상태 배지·작업 칩·정렬·필터는 aiTasksPage.test.tsx 「AI 위임 작업 AI별 보기」(vitest)가 지킨다.
test('AI별 보기로 바꾸면 AI 현황 API 결과가 AI 한 줄씩 보인다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
  await setup(page)
  const agents = await mockApi(
    page,
    'GET',
    '/api/v1/me/ai-agents',
    createAiAgentsResponse([
      createAiAgentStatus(11, 'AI 개발자1', {
        works: [createAiAgentWork({ number: 1090, title: 'AI별로 보고 싶다', state: 'INPUT_REQUIRED' })],
      }),
    ]),
    { capture: true },
  )
  await page.goto('/me/ai-tasks')
  await page.getByTestId('ai-view-agents').click()

  await expect(page.getByTestId('ai-agent-11')).toContainText('AI 개발자1')
  await expect(page.getByTestId('ai-agent-11-work-WP-1090')).toBeVisible()
  await expect(page).toHaveURL(/[?&]view=agents/)
  expect(agents.lastRequest()?.searchParams.get('scope')).toBe('MINE')
})

// AI별 보기의 30초 갱신(WP-3423) — 초점을 이어 받은 AI 행이 다음 갱신에서 자리를 옮겨도 초점이 남는다.
// Chromium 은 초점 둔 요소를 DOM 에서 옮기면 blur 를 내지만 jsdom 은 내지 않아 실제 브라우저로만 판정된다.
test('AI별 보기에서 초점을 받은 AI 행이 다음 갱신에 아래로 밀려도 초점이 그 행에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const AGENTS = '/api/v1/me/ai-agents'
  const work = createAiAgentWork({ number: 1090, title: 'AI별로 보고 싶다' })
  const respond = (xWorks: typeof work[], yWorks: typeof work[]) =>
    mockApi(page, 'GET', AGENTS, createAiAgentsResponse([
      createAiAgentStatus(11, 'AI 개발자1', { works: xWorks }),
      createAiAgentStatus(12, 'AI 개발자2', { works: yWorks }),
    ]))
  await page.clock.install()
  await setup(page)
  await respond([work], [])
  await page.goto('/me/ai-tasks?view=agents')
  const x = page.getByTestId('ai-agent-11')
  const lead = page.getByTestId('ai-agent-11-lead').getByRole('link')
  await expect(lead).toBeVisible()

  // 키보드로 「지금 하는 일」 링크까지 — 뷰 전환 단추에서 Tab(칸 수에 묶이지 않게 상한만 둔다).
  await page.getByTestId('ai-view-agents').focus()
  for (let i = 0; i < 15; i++) {
    if (await lead.evaluate((el) => el === document.activeElement)) break
    await page.keyboard.press('Tab')
  }
  await expect(lead).toBeFocused()

  // 첫 갱신 — X 의 일이 끝나 링크가 사라지면 X 의 행이 초점을 받는다.
  await respond([], [])
  await page.clock.fastForward(31_000)
  await expect(lead).toHaveCount(0)
  await expect(x).toBeFocused()

  // 다음 갱신 — 쉬던 Y 가 일을 시작해 X 위로 온다. X 의 행은 DOM 에서 옮겨져도 초점을 지킨다.
  await respond([], [createAiAgentWork({ number: 1091, title: '새로 맡은 일' })])
  await page.clock.fastForward(31_000)
  await expect(page.getByTestId('ai-agent-12-work-WP-1091')).toBeVisible()
  await expect(page.locator('[data-roster-row]').first()).toHaveAttribute('data-testid', 'ai-agent-12')
  await expect(x).toBeFocused()
})

// 행 ⋯ 메뉴(WP-2834) — 마지막 칸에 「무소식 아이콘 + 시각 + ⋯」가 한 줄로 들어가야 한다(가장 긴 「23시간 전」 무소식 행 기준).
// 글자가 줄바꿈하거나 ⋯ 와 겹치거나 칸 밖으로 넘치면 정리 대상 행(끊긴 기록)이 가장 먼저 깨진다.
const STALE_LONG = createIssue({
  id: 460, number: 460, title: '끊긴 지 오래된 작업', status: 'IN_PROGRESS', assignees: [agent],
  agentWork: [createAgentWork({ worker: agent, state: 'WORKING', stale: true, viewerCanCancel: true, updatedAt: minutesAgo(23 * 60 + 20) })],
})
for (const width of [1024, 1280, 1440, 2560]) {
  test.describe(`AI 위임 작업 마지막 칸 ⋯ @${width}px`, { tag: '@layout' }, () => {
    test.use({ viewport: { width, height: 900 } })
    test('무소식 「23시간 전」 행에서 시각은 한 줄이고 32px ⋯ 와 겹치지 않으며 칸 안에 든다', async ({ authenticatedPage: page }) => {
      await setup(page, [STALE_LONG, ...ROWS])
      await page.goto('/me/ai-tasks')
      const last = page.getByTestId('ai-row-460-last')
      const more = page.getByTestId('ai-row-460-more')
      await expect(last).toBeVisible()
      await expect(last).toContainText('23시간 전')
      const l = (await last.boundingBox())!
      const m = (await more.boundingBox())!
      const cell = (await page.getByTestId('ai-row-460').locator('td').last().boundingBox())!
      // 한 줄 — 글자 크기 12px 의 줄 높이(16px) 근처, 두 줄이면 32px 이상.
      expect(l.height).toBeLessThanOrEqual(20)
      // ⋯ 는 32×32px 이상 — 포인터·터치 최소 타깃(WP-2834 리뷰 후속).
      expect(m.width).toBeGreaterThanOrEqual(32)
      expect(m.height).toBeGreaterThanOrEqual(32)
      // 겹침 없음 — 시각 오른쪽 끝 ≤ ⋯ 왼쪽 끝.
      expect(l.x + l.width).toBeLessThanOrEqual(m.x + 0.5)
      // 칸 안 — ⋯ 가 칸 오른쪽 끝을 넘지 않고 시각이 칸 왼쪽에서 시작한다.
      expect(m.x + m.width).toBeLessThanOrEqual(cell.x + cell.width + 0.5)
      expect(l.x).toBeGreaterThanOrEqual(cell.x - 0.5)
      // 표 자체도 가로로 넘치지 않는다.
      const { scrollWidth, clientWidth } = await page.getByTestId('ai-tasks-table').evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }))
      if (width >= 1280) expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
    })
  })
}

// 행 ⋯ 메뉴 키보드(WP-2834) — Tab → Enter(메뉴) → ArrowDown(작업 기록 정리…) → Enter(확인 창) → Escape 로 닫으면 초점이 ⋯ 로 돌아온다.
// jsdom 은 Radix 가 초점을 거두는 시점을 재현하지 못해 실제 브라우저로만 판정된다.
test('⋯ 메뉴를 키보드로 열어 작업 기록 정리 확인 창을 열고 닫으면 초점이 ⋯ 로 돌아온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await setup(page, [STALE_LONG, ...ROWS])
  await page.goto('/me/ai-tasks')
  const more = page.getByTestId('ai-row-460-more')
  await expect(more).toBeVisible()

  // Tab 으로 ⋯ 까지 — 행 제목 링크에서 출발해 다음 초점 칸으로 옮긴다(표 안 초점 칸 수에 묶이지 않게 상한만 둔다).
  await page.getByTestId('ai-row-460').getByRole('link', { name: '끊긴 지 오래된 작업' }).focus()
  for (let i = 0; i < 8; i++) {
    if (await more.evaluate((el) => el === document.activeElement)) break
    await page.keyboard.press('Tab')
  }
  await expect(more).toBeFocused()

  // Enter 로 메뉴 → ArrowDown 으로 「작업 기록 정리…」 → Enter 로 확인 창.
  await page.keyboard.press('Enter')
  const menu = page.getByTestId('ai-row-460-menu')
  await expect(menu).toBeVisible()
  const item = page.getByTestId(`ai-row-460-cancel-${agent.id}`)
  for (let i = 0; i < 6; i++) {
    if (await item.evaluate((el) => el === document.activeElement || el.hasAttribute('data-highlighted'))) break
    await page.keyboard.press('ArrowDown')
  }
  await expect(item).toHaveAttribute('data-highlighted', '')
  await page.keyboard.press('Enter')
  await expect(page.getByText('작업 기록을 정리할까요?')).toBeVisible()
  await expect(page.getByTestId(`agent-work-${agent.id}-cancel-confirm`)).toBeVisible()

  // 닫으면(Escape) 초점이 ⋯ 로 — body 로 빠지지 않는다. 행도 그대로.
  await page.keyboard.press('Escape')
  await expect(page.getByText('작업 기록을 정리할까요?')).toHaveCount(0)
  await expect(more).toBeFocused()
  await expect(page.getByTestId('ai-row-460')).toBeVisible()
})

// 툴바 단추 높이(WP-3110) — 범위·빠른 필터 facet·뷰 전환이 32px 한 높이이고 윗선이 같다. 클래스 단언은 jsdom 이 하지만 실제 높이·윗선은 브라우저만 잴 수 있다.
async function expectToolbarBoxes(page: Page, ids: string[]) {
  const boxes = await Promise.all(ids.map(async (id) => (await page.getByTestId(id).boundingBox())!))
  for (const [i, b] of boxes.entries()) expect(Math.abs(b.height - 32), ids[i]).toBeLessThanOrEqual(0.5)
  const ys = boxes.map((b) => b.y)
  expect(Math.max(...ys) - Math.min(...ys), '윗선').toBeLessThanOrEqual(0.5)
}

test('툴바 범위·필터 칩·뷰 전환과 빠른 필터 칩이 32px 이고 툴바 윗선이 같다 (WP-3110)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await setup(page)
  await page.goto('/me/ai-tasks?scope=all')
  await expect(page.getByTestId('ai-row-412')).toBeVisible()
  await expectToolbarBoxes(page, ['ai-scope-mine', 'ai-scope-all', 'quick-filter-status-trigger', 'quick-filter-priority-trigger', 'ai-view-issues', 'ai-view-agents'])
  const chips = page.getByTestId('ai-quick-chips').getByRole('button')
  const n = await chips.count()
  expect(n).toBeGreaterThan(0)
  for (let i = 0; i < n; i++) expect(Math.abs((await chips.nth(i).boundingBox())!.height - 32)).toBeLessThanOrEqual(0.5)
})

test('AI별 보기에서도 범위와 뷰 전환이 32px 한 윗선이다 (WP-3110)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await setup(page)
  await mockApi(page, 'GET', '/api/v1/me/ai-agents', createAiAgentsResponse([createAiAgentStatus(11, 'AI 개발자1', { works: [] })]))
  await page.goto('/me/ai-tasks?view=agents')
  await expect(page.getByTestId('ai-agent-11')).toBeVisible()
  await expectToolbarBoxes(page, ['ai-scope-mine', 'ai-scope-all', 'ai-view-issues', 'ai-view-agents'])
})

// 창 렌더링(WP-3574) — 행이 많아도 화면 안은 빈 줄 없이 행으로 차고, 생략한 구간의 높이가 실제 행 높이와 맞는다. 실제 배치·스크롤·초점은 브라우저만 판정한다.
test('행이 300개면 화면 근처만 그리고, 중간에서도 화면이 행으로 차며 ⋯ 메뉴를 닫으면 자리와 초점이 그대로다', { tag: ['@layout', '@input'] }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const many = Array.from({ length: 300 }, (_, i) =>
    createIssue({
      id: 1000 + i, number: 1000 + i, projectKey: i < 150 ? 'WP' : 'OPS', title: `행 ${i + 1}`, status: 'IN_PROGRESS', assignees: [agent],
      // 묶음 머리가 섞인 높이도 본다 — WP 앞 20행은 에픽 묶음, OPS 앞 20행은 「에픽 없음」 묶음이고 나머지는 머리 없는 행이다.
      aiGroup: i < 20 ? { epicNumber: 999, size: 20, epicChildCount: 20, epicChildDoneCount: 0 } : i >= 150 && i < 170 ? { epicNumber: null, size: 20, epicChildCount: 0, epicChildDoneCount: 0 } : undefined,
      agentWork: [createAgentWork({ state: 'WORKING', note: '작업 중', updatedAt: minutesAgo(90) })],
    }),
  )
  await setup(page, many)
  await page.goto('/me/ai-tasks')
  await expect(page.getByTestId('ai-row-1000')).toBeVisible()
  const table = page.getByTestId('ai-tasks-table').locator('table')
  const rows = table.locator('tr[data-testid^="ai-row-"]')
  expect(await rows.count()).toBeLessThan(100)

  /** 표를 담은 세로 스크롤 영역의 위치를 읽거나(to 생략) 옮긴다 — to 는 스크롤 범위에 대한 비율. */
  const scroll = (to?: number) =>
    table.evaluate((el, ratio) => {
      let box = el.parentElement!
      // 표를 감싼 가로 스크롤 칸도 overflow-y 가 auto 로 계산되므로, 세로로 실제 넘치는 칸을 고른다.
      while (!(/(auto|scroll)/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 1)) box = box.parentElement!
      if (ratio !== null) box.scrollTop = (box.scrollHeight - box.clientHeight) * ratio
      return box.scrollTop
    }, to ?? null)

  // 처음부터 끝까지 훑으며 줄마다 실제 높이를 모은다 — 생략 구간(빈 줄) 높이가 실제 줄 높이와 맞는지 볼 기준.
  const heights = new Map<string, number>()
  // 같은 줄이 화면 가운데에서와 창 가장자리(빈 줄 옆)에서 다르게 재진 경우 — 다르면 재 둔 높이가 어긋나 전체 높이가 틀어진다.
  const unstable: string[] = []
  for (let step = 0; step <= 30; step++) {
    await scroll(step / 30)
    await nextFrame(page)
    for (const [id, height] of await table.locator('tbody tr[data-index]').evaluateAll((els) =>
      els.map((e) => [e.getAttribute('data-testid')!, e.getBoundingClientRect().height] as const),
    )) {
      const known = heights.get(id)
      if (known !== undefined && Math.abs(known - height) >= 0.25) unstable.push(`${id}: ${known} → ${height}`)
      heights.set(id, height)
    }
  }
  expect(unstable).toEqual([])
  // 프로젝트 머리 2 + 묶음 머리 2 + 행 300.
  expect(heights.size).toBe(304)
  const expected = [...heights.values()].reduce((sum, h) => sum + h, 0)
  await expect
    .poll(async () => Math.abs((await table.evaluate((el) => el.getBoundingClientRect().height - el.querySelector('thead')!.getBoundingClientRect().height)) - expected))
    .toBeLessThanOrEqual(1)
  // 끝까지 내리면 마지막 행의 아랫면이 표 아랫면이다.
  await scroll(1)
  await expect
    .poll(async () => {
      const row = (await page.getByTestId('ai-row-1299').boundingBox())!
      const box = (await table.boundingBox())!
      return Math.abs(row.y + row.height - (box.y + box.height))
    })
    .toBeLessThanOrEqual(2)

  // 중간 — 화면 가운데가 빈 줄이 아니라 행이다.
  await scroll(0.5)
  const viewportCenter = async () => {
    const box = (await table.boundingBox())!
    return page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('tr')?.getAttribute('data-testid') ?? null, [box.x + 200, 450] as const)
  }
  await expect.poll(viewportCenter).toMatch(/^ai-row-\d+$/)
  expect(await rows.count()).toBeLessThan(100)

  // 보이는 행의 ⋯ 를 열고 Esc 로 닫는다.
  const id = (await viewportCenter())!
  const more = page.getByTestId(`${id}-more`)
  const before = await scroll()
  await more.click()
  await expect(page.getByTestId(`${id}-menu`)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId(`${id}-menu`)).toHaveCount(0)
  await expect(more).toBeFocused()
  expect(await scroll()).toBe(before)
})

// 긴 이슈 키(WP-3679) — ID 열이 고정 72px 이면 9자 이상 키가 두 줄로 꺾이고 제목 칸의 유형 아이콘을 덮는다. 줄 수·겹침은 브라우저만 잰다.
const LONG_KEY_ROWS = [['WP', 1], ['PERF', 1495], ['PLATFORM', 1440], ['PERFORMANC', 12345]].map(([projectKey, number], i) =>
  createIssue({
    id: 700 + i, projectKey: String(projectKey), number: Number(number), title: '긴 이슈 키 옆에서도 제목이 남아 있어야 하는 작업',
    status: 'IN_PROGRESS', assignees: [agent], agentWork: [createAgentWork()],
  }),
)

for (const width of [1024, 1280, 1440]) {
  test(`이슈 키가 길어도 한 줄로 보이고 제목 칸을 덮지 않는다 @${width}`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width, height: 900 })
    await setup(page, LONG_KEY_ROWS)
    await page.goto('/me/ai-tasks')
    for (const issue of LONG_KEY_ROWS) {
      const cells = page.getByTestId(`ai-row-${issue.id}`).locator('td')
      await expect(cells.nth(2)).toHaveText(`${issue.projectKey}-${issue.number}`)
      // 키 글자가 실제로 그려진 자리 — 칸 상자가 아니라 글자를 재야 넘침이 보인다.
      const key = await cells.nth(2).evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const rects = [...range.getClientRects()]
        return { lines: new Set(rects.map((r) => Math.round(r.top))).size, right: Math.max(...rects.map((r) => r.right)) }
      })
      expect(key.lines, `${issue.projectKey} 줄 수`).toBe(1)
      // 제목 칸 내용의 왼쪽 끝은 맨 앞 유형 아이콘이다.
      const content = (await cells.nth(3).locator(':scope > div > div > :first-child').boundingBox())!
      expect(key.right + 4, `${issue.projectKey} 겹침`).toBeLessThanOrEqual(content.x)
      // 링크 상자는 min-w(96px)라 늘 96 이상이다 — 자르는 줄(overflow-hidden) 안에 다 들어 있어야 제목이 실제로 보인다.
      const link = (await cells.nth(3).getByRole('link').boundingBox())!
      const line = (await cells.nth(3).locator(':scope > div > div').boundingBox())!
      expect(link.x + link.width, `${issue.projectKey} 제목 잘림`).toBeLessThanOrEqual(line.x + line.width + 0.5)
    }
  })
}

// 표가 최소 폭보다 좁은 자리(앱 레일을 펼친 1024 등) — 긴 키가 늘린 몫을 표 최소 폭에 더해야 제목 칸이 최소 몫(11rem = 176px)을 지킨다.
test('긴 이슈 키가 있어도 좁은 자리에서 제목 칸이 176px 아래로 줄지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await setup(page, LONG_KEY_ROWS)
  await page.goto('/me/ai-tasks')
  await page.getByTestId('ai-tasks-table').evaluate((el) => { el.style.width = '40rem' })
  const title = page.getByTestId('ai-row-703').locator('td').nth(3)
  await expect.poll(async () => Math.round((await title.boundingBox())!.width)).toBe(176)
})

test('짧은 키만 있으면 ID 열은 72px 그대로다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await setup(page)
  await page.goto('/me/ai-tasks')
  await expect(page.getByTestId('ai-row-412')).toBeVisible()
  const th = page.getByTestId('ai-tasks-table').getByRole('columnheader', { name: 'ID', exact: true })
  expect(Math.abs((await th.boundingBox())!.width - 72)).toBeLessThanOrEqual(1)
})
