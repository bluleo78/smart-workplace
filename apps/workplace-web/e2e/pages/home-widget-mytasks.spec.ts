import type { Page } from '@playwright/test'

import { createIssue, createIssueSearchResponse } from '../factories/issue.factory'
import { mockApi } from '../fixtures/api-mock'
import { expect, test } from '../fixtures/auth.fixture'

// 홈 "내 작업" 위젯 E2E — 홈 → 위젯 → 이슈 상세 배선(@wiring) 1건만 남긴다(WP-971).
// 그룹 헤더 → 필터 조회 주소, 빈 상태·구독 변동 라인, 한쪽 조회 5xx → 오류+재시도는
// 화면 테스트 src/components/home/widgets/dashboard/myTasksBody.test.tsx 가 지킨다.

/** 내 작업 위젯 두 엔드포인트 + 레이아웃을 한 번에 모킹하는 헬퍼.
 * LIFO 라우트 우선순위 때문에 page.goto 직전에 호출한다. */
async function mockTasks(
  page: Page,
  assigned: ReturnType<typeof createIssue>[],
  watched: ReturnType<typeof createIssue>[],
) {
  await mockApi(page, 'GET', '/api/v1/me/issues', createIssueSearchResponse(assigned))
  await mockApi(page, 'GET', '/api/v1/me/watched-issues', createIssueSearchResponse(watched))
  // 대시보드 레이아웃: my_tasks 위젯이 마운트되도록 한다.
  // auth.fixture 기본값({widgets:[]}) 보다 나중에 등록해 LIFO 로 우선 적용됨.
  await mockApi(page, 'GET', '/api/v1/me/dashboard', {
    widgets: [{ type: 'my_tasks', count: 5, hidden: false }],
  })
}

// 버킷 순서·중복 제거·미시작 TODO 행·대기 건수는 myTasks.test.ts(buildMyTaskRows)가 담당 — 여기선 위젯 연결·이동만 본다.
test('행 클릭 시 이슈 상세로 이동한다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
  await mockTasks(
    page,
    [createIssue({ id: 40, projectKey: 'API', number: 7, title: 'RLS 수정', status: 'IN_PROGRESS' })],
    [],
  )
  // 이슈 상세 페이지 최소 스텁 — ECONNREFUSED/frame-detached 방지.
  await mockApi(page, 'GET', '/api/v1/projects/API/issues/7', {
    summary: createIssue({ id: 40, projectKey: 'API', number: 7, title: 'RLS 수정' }),
    body: null,
    comments: [],
    history: [],
    attachments: [],
  })
  await page.goto('/')
  await page.getByTestId('dash-mytasks').getByRole('link', { name: '이슈 열기: RLS 수정' }).click()
  await expect(page).toHaveURL(/\/projects\/API\/issues\/7/)
})

// WP-2926 — 부제 보조 링크의 실제 높이를 브라우저에서 잰다(jsdom 은 기하를 못 재므로 @layout): 28px 박스(min-h-7·py-1.5)가
// 회귀로 줄어 24 미만이 되면 붉게 든다. 두 갈래(비빈 「할 일 n건」·빈 상태 「구독 중 n건」)를 한 테스트에서 재현한다.
test('부제 보조 링크는 두 갈래 모두 24×24 이상이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // 비빈 상태 — 「할 일 n건」
  await mockTasks(page, [createIssue({ id: 40, projectKey: 'API', number: 7, title: 'RLS 수정', status: 'IN_PROGRESS' })], [])
  await page.goto('/')
  const today = page.getByTestId('dash-mytasks-today')
  await expect(today).toBeVisible()
  // 오늘 요약 링크도 보조 링크와 같은 28px 박스(py-1.5)라 함께 잰다. round 로 감싸면 23.99 같은 서브픽셀 미달이
  // 통과해 버리므로(회귀선의 목적과 정반대 구간) 원값 그대로 비교한다.
  expect((await today.boundingBox())!.height).toBeGreaterThanOrEqual(24)
  // 브라우저 접근 이름은 요소 경계에 공백이 붙어 「할 일 1건」으로 잡힌다 — \s* 로 받되 수 표기까지
  // 묶어야 WP-2930 의 「+건」 표기 회귀를 놓치지 않는다(리뷰 지적 3).
  const waiting = page.getByRole('link', { name: /^할 일\s*\d+\+?건$/ })
  await expect(waiting).toBeVisible()
  expect((await waiting.boundingBox())!.height).toBeGreaterThanOrEqual(24)
  // 화면에 그려진 글자에도 「할 일」과 수 사이 공백이 남아야 한다 — 까닭은 아래 「구독 중」 갈래의 innerText 단언과 같다.
  expect((await waiting.innerText()).trim()).toMatch(/^할 일 \d+\+?건$/)

  // 빈 상태 — 「구독 중 n건」
  await mockTasks(page, [], [createIssue({ id: 20, number: 20, updatedAt: new Date().toISOString() })])
  await page.goto('/')
  // 같은 「구독 중 …」으로 시작하는 빈 상태 안내 링크(「구독 작업 오늘 n건 변경」)와 겹치지 않게
  // 끝까지 붙은 「n건」으로 끝나는 선택자를 쓴다(Task 1 단위 테스트와 동일한 선택자).
  const watched = page.getByRole('link', { name: /^구독 중 \d+건$/ })
  await expect(watched).toBeVisible()
  expect((await watched.boundingBox())!.height).toBeGreaterThanOrEqual(24)
  // 리뷰 지적 1 — 화면에 실제로 그려진 글자(innerText)에도 공백이 남아야 한다. inline-flex 아래 텍스트가 익명
  // flex 항목이 되어 끝 공백이 날아가면(깨진 마크업) 브라우저는 두 줄로 그려 「구독 중\n1건」이 나온다 —
  // 공백을 \s+ 로 몰아주면 그 개행까지 지워 회귀를 통과시켜 버리므로, 줄바꿈만 trim 한 채 그대로 비교한다.
  expect((await watched.innerText()).trim()).toMatch(/^구독 중 \d+건$/)
})
