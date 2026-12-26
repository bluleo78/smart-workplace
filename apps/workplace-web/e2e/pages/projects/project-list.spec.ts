// 프로젝트 목록 모니터링 리스트 E2E — 목록 API → 행(진행률) 배선 1건(@wiring)과,
// jsdom 이 잴 수 없는 최근 활동 시각 칸의 줄바꿈·넘침(@layout, WP-2458)과 정렬 토글의 히트 영역(@layout, WP-2732)만 둔다.
// 배지·유형 칩·즐겨찾기 핀과 사용자별 저장 키(WP-701)·행 클릭 이동·빈 상태·여러 페이지 이어 받기와 이름순(WP-863)은
// 페이지 테스트 src/pages/projects/projectList.test.tsx 가, 만들기 대화상자 유효성은 projectCreateValidation.test.tsx 가 지킨다(WP-971).
// mockApi 는 url.pathname 정확 일치(=exact path, 글로브 X). 기존 projects.spec.ts 패턴 참조.
import { createPageResponse, mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { boxOf } from '../../fixtures/layout'
import { createProject } from '../../factories/project.factory'

const projects = [
  createProject({ key: 'EX', name: '예제', type: 'TEAM', issueTotal: 18, issueDone: 11, memberCount: 4, memberIds: [1, 2, 3], memberNames: ['김하나', '이둘', '박셋'] }),
  createProject({ key: 'EMP', name: '빈 프로젝트', type: 'TEAM', issueTotal: 0, issueDone: 0, memberCount: 1, memberIds: [4], memberNames: ['최멤버'] }),
  createProject({ key: 'DONE1', name: '완료 프로젝트', type: 'TEAM', issueTotal: 12, issueDone: 12, memberCount: 2, memberIds: [5, 6], memberNames: ['한', '서'] }),
]

test.beforeEach(async ({ authenticatedPage: page }) => {
  // mockApi 는 pathname 정확 일치 — /api/v1/projects 사용 (쿼리스트링 무관하게 라우팅됨)
  await mockApi(page, 'GET', '/api/v1/projects', createPageResponse(projects))
})

test('진행률 라벨이 행에 표시된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
  await page.goto('/projects')
  // round(11/18*100)=61 → "18개 중 61% 완료". 상태별 문구(이슈 없음·모두 완료)는 projectProgress 단위 테스트(WP-412).
  await expect(page.getByTestId('project-row-EX')).toContainText('18개 중 61% 완료')
})

// 최근 활동 시각이 「N시간 전」에서 두 줄로 접히지 않는다 — 폭·높이·겹침은 jsdom 이 잴 수 없어 E2E(WP-2458).
test.describe('최근 활동 시각 (WP-2458)', { tag: ['@layout'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 파일 맨 위 beforeEach 보다 나중에 등록돼 덮는다(Playwright 라우트는 마지막 등록이 우선).
    const hoursAgo = new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString()
    const minsAgo = new Date(Date.now() - 11 * 60 * 1000).toISOString()
    await mockApi(
      page,
      'GET',
      '/api/v1/projects',
      createPageResponse([
        // 아바타 3개 + 「+2」 — 가장 긴 시각(23시간 전)과 같은 행에서 겹치지 않는지 본다.
        createProject({ key: 'HRS', name: '23시간 프로젝트', type: 'TEAM', memberCount: 5, memberIds: [1, 2, 3], memberNames: ['김하나', '이둘', '박셋'], updatedAt: hoursAgo }),
        createProject({ key: 'MIN', name: '11분 프로젝트', type: 'TEAM', memberCount: 1, memberIds: [4], memberNames: ['최멤버'], updatedAt: minsAgo }),
      ]),
    )
  })

  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 1024, height: 800 },
  ]) {
    test(`${viewport.width}px 에서 「23시간 전」이 한 줄로 아바타와 겹치지 않고 들어간다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize(viewport)
      await page.goto('/projects')

      const hours = page.getByTestId('project-updated-HRS')
      const mins = page.getByTestId('project-updated-MIN')
      await expect(hours).toHaveText('23시간 전')
      await expect(mins).toBeVisible()

      // boxOf — 보일 때까지 기다린 뒤 안정된 상자(null 아님)를 준다(e2e/fixtures/layout.ts).
      const hBox = await boxOf(hours)
      const mBox = await boxOf(mins)
      // (a) 두 시각 모두 한 줄 — 높이가 같다.
      expect(hBox.height).toBeCloseTo(mBox.height, 0)

      // (b) 두 행 높이가 같다 — 시각이 접혀 행이 커지지 않는다.
      const hRow = await boxOf(page.getByTestId('project-row-HRS'))
      const mRow = await boxOf(page.getByTestId('project-row-MIN'))
      expect(hRow.height).toBeCloseTo(mRow.height, 0)

      // 「+2」 원이 세 번째 아바타 위에 칠해진다 — 겹치는 왼쪽 부분의 맨 위 요소가 「+2」 자신이어야 한다(WP-3643).
      // 어느 것이 위에 칠해지는지는 jsdom 이 판정할 수 없어 E2E.
      const more = page.getByTestId('project-row-HRS').getByText('+2')
      const onTop = await more.evaluate((el) => {
        const b = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(b.left + 4, b.top + b.height / 2))
      })
      expect(onTop).toBe(true)

      // (c) 글자가 시각 칸(w-14) 밖으로 넘치지 않는다 — Chromium 은 오른쪽 정렬 글자가 넘치면 왼쪽으로 삐져나와 scrollWidth 로는 못 잡는다
      // (w-12 + nowrap 으로 깨 overLeft 에서 실패 확인). 넘치는 방향은 엔진마다 달라 글자 자체(Range) 상자를 양쪽 모두 스팬 상자와 비교한다.
      // 웹 글꼴이 바뀐 뒤 재야 폭이 맞다.
      await page.evaluate(() => document.fonts.ready)
      const text = await hours.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const t = range.getBoundingClientRect()
        const b = el.getBoundingClientRect()
        return { overLeft: b.left - t.left, overRight: t.right - b.right }
      })
      expect(text.overLeft).toBeLessThanOrEqual(0.5)
      expect(text.overRight).toBeLessThanOrEqual(0.5)
      // 칸(justify-end)이 넘쳐 아바타가 왼쪽 이웃 칸으로 밀리지도 않는다.
      const stack = await boxOf(hours.locator('xpath=preceding-sibling::*[1]'))
      const parent = await boxOf(hours.locator('xpath=..'))
      expect(stack.x).toBeGreaterThanOrEqual(parent.x - 0.5)
    })
  }
})

// 정렬 토글의 히트 영역이 WCAG 2.5.8·디자인 시스템 최소 24px 이상이다(WP-2732).
// 높이 판정은 jsdom 이 못 재 E2E. 데스크톱은 머리 줄의 py-2 를 버튼 음수 마진이 상쇄해 줄 높이가 그대로여야 한다(목록이 밀리지 않음).
test('정렬 토글의 히트 영역이 24px 이상이고 머리 줄은 커지지 않는다 (WP-2732)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/projects')

  const toggle = page.getByTestId('project-sort-toggle')
  const box = await boxOf(toggle)
  expect(box.height).toBeGreaterThanOrEqual(24)

  // 머리 줄(버튼의 부모) 높이 — 기존 33px(py-2 16 + 글자 16 + 아래 테두리 1). 글꼴 반올림 여유 1px 을 두고 34 이하.
  const header = await boxOf(toggle.locator('..'))
  expect(header.height).toBeLessThanOrEqual(34)
})

// 모바일은 터치 타겟 44px 을 그대로 지킨다 — 데스크톱 분기를 더하면서 모바일 분기가 뒤바뀌지 않았는지(WP-2732).
test('모바일에서 정렬 토글의 히트 영역이 44px 이상이다 (WP-2732)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto('/projects')

  const box = await boxOf(page.getByTestId('project-sort-toggle'))
  expect(box.height).toBeGreaterThanOrEqual(44)
})
