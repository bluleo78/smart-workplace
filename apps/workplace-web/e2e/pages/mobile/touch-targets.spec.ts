// 휴대폰에서 작은 버튼·링크의 터치 영역(WP-734) — 보이는 크기는 그대로 두고, 터치(pointer: coarse)에서 실제로 눌리는 영역이 24×24px
// (WCAG 2.2 「대상 크기(최소)」) 이상인지 화면마다 잰다. 홈 메일 안내 「닫기」 14px·드라이브 「팀 공간 만들기」 16px 처럼 아이콘만 있는 버튼이
// 손가락으로 누르기 어려웠다.
import type { MailSummary, MessagingSummary } from '../../../src/types/dashboard'
import type { AgentResponse } from '../../../src/types/agent'
import { calendar } from '../../factories/calendar.factory'
import { createSpace, personalSpace } from '../../factories/drive.factory'
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory'
import { setupAdminAuth, setupRoleDetailMocks } from '../../fixtures/admin.fixture'
import { mockApi } from '../../fixtures/api-mock'
import { stubChannelMessages } from '../../fixtures/mobile-chat'
import { expect, expectTouchTarget, test } from '../../fixtures/mobile.fixture'

test('홈 — 메일 분류 안내의 「닫기」·「켜기」와 위젯 머리말 링크', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  await mockApi(page, 'GET', '/api/v1/me/issues', createIssueSearchResponse([createIssue({ id: 7, number: 7 })]))
  const mail: MailSummary = { unreadCount: 2, needsReplyCount: 0, classificationActive: false, recent: [] }
  await mockApi(page, 'GET', '/api/v1/me/mail-summary', mail)
  const messaging: MessagingSummary = {
    unreadConversationCount: 0,
    needsReplyCount: 0,
    aiAttentionCount: 0,
    attentionCount: 0,
    recent: [],
  }
  await mockApi(page, 'GET', '/api/v1/me/messaging-summary', messaging)
  await page.route((u) => u.pathname === '/api/v1/me/dashboard', (r) =>
    r.request().method() === 'GET'
      ? r.fulfill({
        json: {
          widgets: ['synthesis', 'my_tasks'].map((id) => ({ id, type: id, count: 3, hidden: false, collapsed: false })),
        },
      })
      : r.fallback())
  await page.goto('/')

  const cta = page.getByTestId('dashboard-mail-cta')
  await expectTouchTarget(cta.getByRole('button', { name: '닫기' }))
  await expectTouchTarget(cta.getByRole('link', { name: '켜기' }))
  // WP-2735: 닫기 단추 박스는 이제 데스크톱에서도 24×24 이상(size-6)이고, 보이는 아이콘은 그대로 14px.
  // 터치 전용 pointer-coarse 확장 유틸은 남기되(5px 만, HIT_AREA_COARSE_TIGHT) 이웃 「켜기」 링크의 탭을 덮지 않게 한다 — 위 expectTouchTarget 둘이 그것을 지킨다.
  const closeBox = (await cta.getByRole('button', { name: '닫기' }).boundingBox())!
  expect(Math.round(closeBox.width)).toBeGreaterThanOrEqual(24)
  expect(Math.round(closeBox.height)).toBeGreaterThanOrEqual(24)
  const closeIcon = (await cta.getByRole('button', { name: '닫기' }).locator('svg').boundingBox())!
  expect(Math.round(closeIcon.width)).toBe(14)
  expect(Math.round(closeIcon.height)).toBe(14)
  // 고정 탭바 아래로 내려온 링크는 스크롤해야 눌린다 — 터치 대상 검증은 대상 자체를 위한 것이지 스크롤 위치가 아니다(WP-2076).
  await page.getByRole('link', { name: /내 작업/ }).first().scrollIntoViewIfNeeded()
  await expectTouchTarget(page.getByRole('link', { name: /내 작업/ }).first())
  // WP-2926 — 부제 보조 링크와 오늘 요약 링크가 포인터 터치에서 실제로 눌리는 총 영역(박스 + ::after 5px 확장)이
  // 36px 이상인지 잰다. min 36 의 프로브(중심에서 17.5px)는 28px 박스(반지름 14) 바깥이자 확장 끝(19px) 안쪽이라,
  // HIT_AREA_COARSE_TIGHT 를 걷어내면 실패한다 — 박스 안쪽만 찌르면 확장 유무를 못 가린다(리뷰 지적).
  await page.getByTestId('dash-mytasks-today').scrollIntoViewIfNeeded()
  await expectTouchTarget(page.getByTestId('dash-mytasks-today'), 36)
  // 브라우저 접근 이름은 요소 경계에 공백이 붙어 「1건 이 나를 기다림」으로 잡힌다 — \s* 로 받되 수 표기까지
  // 묶어야 WP-2930 의 「+건」 표기 회귀를 놓치지 않는다(리뷰 지적 3).
  const waiting = page.getByRole('link', { name: /^\d+\+?건\s*이 나를 기다림$/ })
  await waiting.scrollIntoViewIfNeeded()
  await expectTouchTarget(waiting, 36)
})

// WP-2926 리뷰 후속 — 오늘 요약 실패 띠(LoadErrorState)가 보일 때의 갈래. 띠 아래 간격이 부제 링크의 포인터 터치 확장
// (HIT_AREA_COARSE_TIGHT, 사방 5px)보다 좁으면 링크 ::after 가 위로 솟아 띠의 「다시 시도」 단추 아래를 덮는다(레이아웃 기하 — @layout).
test('홈 — 내 작업 요약 실패 띠 아래 간격이 부제 링크 터치 확장(5px)보다 좁지 않다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  await mockApi(page, 'GET', '/api/v1/me/issues', createIssueSearchResponse([createIssue({ id: 7, number: 7 })]))
  await page.route((u) => u.pathname === '/api/v1/me/dashboard', (r) =>
    r.request().method() === 'GET'
      ? r.fulfill({ json: { widgets: [{ id: 'my_tasks', type: 'my_tasks', count: 3, hidden: false, collapsed: false }] } })
      : r.fallback())
  // 오늘 요약만 실패 — 나머지 조회는 성공해 위젯 본문(부제 링크)은 그대로 그려져 띠 갈래를 재현한다.
  await mockApi(page, 'GET', '/api/v1/me/overview/today', { message: '오류' }, { status: 500 })
  await page.goto('/')

  const banner = page.getByTestId('dash-mytasks-today-error')
  await expect(banner).toBeVisible()
  await expect(banner.getByTestId('dash-mytasks-today-error-retry')).toBeVisible()
  const waiting = page.getByRole('link', { name: /^\d+\+?건\s*이 나를 기다림$/ })
  await waiting.scrollIntoViewIfNeeded()
  // 띠 상자 아래 ~ 링크 상단 사이 간격이 터치 확장 폭 이상인지 먼저 잰다 — mb-1(4px) 회귀면 여기서 먼저 붉는다.
  // 5 는 hitArea.ts HIT_AREA_COARSE_TIGHT(-inset-[5px]) 와 한 쌍 — 확장 폭을 바꾸면 이 단언도 함께 갱신한다.
  const bannerBox = (await banner.boundingBox())!
  const linkBox = (await waiting.boundingBox())!
  expect(linkBox.y - (bannerBox.y + bannerBox.height), '띠 아래 ↔ 부제 링크 간격(px)').toBeGreaterThanOrEqual(5)
  await expectTouchTarget(waiting, 36)
})

test('드라이브 — 「공간」 머리말의 「팀 공간 만들기」', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.route((u) => u.pathname === '/api/v1/drive/spaces', (r) =>
    r.request().method() === 'GET' ? r.fulfill({ json: [personalSpace(), createSpace()] }) : r.fallback())
  await page.goto('/drive')
  await expectTouchTarget(page.getByRole('button', { name: '팀 공간 만들기' }))
})

test('캘린더 시트 — 「캘린더 추가」와 캘린더 표시 체크박스', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.clock.setFixedTime(new Date('2026-10-13T10:00:00'))
  await page.route((u) => u.pathname === '/api/v1/calendars', (r) =>
    r.fulfill({ json: [calendar({ id: 1, name: 'Works 캘린더' })] }))
  await page.route((u) => u.pathname.startsWith('/api/v1/calendar/events'), (r) =>
    r.request().method() === 'GET' ? r.fulfill({ json: [] }) : r.fallback())
  await page.goto('/calendar')
  await page.getByTestId('mobile-sidebar-trigger').click()
  const sheet = page.getByTestId('mobile-sidebar-sheet')
  await expect(sheet).toBeVisible()
  await expectTouchTarget(sheet.getByTestId('calendar-add'))
  await expectTouchTarget(sheet.getByTestId('calendar-toggle-1'))
  await expectTouchTarget(sheet.getByTestId('calendar-layer-issue-dues'))
  await expectTouchTarget(sheet.getByTestId('calendar-layer-invited'))
})

test('설정 > 에이전트 — 「개인 비서 표시」 스위치', { tag: '@layout' }, async ({ adminPage: page }) => {
  const agents: AgentResponse[] = []
  await page.route(/\/api\/v1\/admin\/agents(\?.*)?$/, (r) =>
    r.request().method() === 'GET' ? r.fulfill({ json: agents }) : r.fallback())
  await page.route('**/api/v1/admin/workspace-assistant', (r) =>
    r.fulfill({ json: { agentUserId: null, agentName: null, hasActiveToken: false, model: null, thinkingDepth: null } }))
  await page.goto('/settings/agents')
  await expectTouchTarget(page.getByTestId('include-personal-toggle'))
})

test('설정 > 역할 상세 — 권한 체크박스(테두리 있는 16px)', { tag: '@layout' }, async ({ adminPage: page }) => {
  await setupAdminAuth(page)
  await setupRoleDetailMocks(page, 3, false)
  await page.goto('/settings/roles/3')
  await expectTouchTarget(page.locator('[id^="perm-"]').first())
})

test('채널 — 메시지 밑 「답글 N개」 스레드 링크', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubChannelMessages(page)
  await page.goto('/chat/channels/1')
  // 위 본문의 멘션 칩 탭이 이 링크로 옮겨지지 않게(uiux-u4 H1) 숨은 영역 대신 버튼 자체가 24px 다.
  await expectTouchTarget(page.getByTestId('message-thread-link-10'))
})
