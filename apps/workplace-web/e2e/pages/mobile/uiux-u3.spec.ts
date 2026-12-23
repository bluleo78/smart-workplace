// 모바일 UI/UX 마감 U3(WP-121) — 코드 리뷰(C1–C3)·UI/UX 재검토(R1–R14) 반영을 고정한다.
// 노트 AI 표식·AI 작성 메뉴, ⋯ 메뉴(포털 키 이벤트·한 항목 인라인·menuitem·포커스), 뒤로가기 바 규격, 탭 루트 헤더 구분선,
// AI 탭 루트 헤더, 이슈 ⋯ 문구·색, 📌 터치 영역, 탭 편집 저장 조건, 캘린더 도구 줄, 빈 상태 규격, 메일 ☰, 연락처 구분선, 목록 머리말.
// ⋯ 를 남기는 화면(이슈 상세·메일 검색)·탭 편집 [저장] 활성 조건·메일 계정 없음의 ☰ 없음은 페이지 테스트
// src/pages/mobile/uiuxU3.test.tsx 가 지킨다(WP-981). 노트 AI 작성 메뉴는 편집 가능 여부가 동기화 서버 연결에 달려 @platform 으로 남는다.
import type { Locator, Page } from '@playwright/test'

import type { WikiPageDetail, WikiRole, WikiSpace } from '../../../src/types/wiki'
import { createIssue, createIssueDetail } from '../../factories/issue.factory'
import { createProject } from '../../factories/project.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expectTheme, tokenColor } from '../../fixtures/contrast'
import { expect, expectNoHorizontalOverflow, stubChat, test } from '../../fixtures/mobile.fixture'
import { gate } from '../../fixtures/wait'

const KEY = 'WP'
const NUM = 2

/** 글자 모양(색·굵기)을 한 번에 읽는다 — ⋯ 메뉴 켜진 토글 표시 확인용. */
const textLook = (l: Locator) =>
  l.evaluate((el) => ({ color: getComputedStyle(el).color, fontWeight: getComputedStyle(el).fontWeight }))

/** 이슈 상세 최소 스텁(headers-nav.spec 과 같다). */
async function stubIssueDetail(page: Page, watchers: { userId: number }[] = []) {
  await page.route(`**/api/v1/projects/${KEY}`, (r) => r.fulfill({ json: createProject() }))
  await page.route(`**/api/v1/projects/${KEY}/members`, (r) => r.fulfill({ json: [] }))
  await page.route((u) => u.pathname === `/api/v1/projects/${KEY}/issues/${NUM}`, (r) =>
    r.request().method() === 'GET'
      ? r.fulfill({
        json: createIssueDetail({
          summary: createIssue({ id: NUM, number: NUM, title: '하단 탭바 도입 검토' }),
          body: '본문',
          comments: [],
          history: [],
        }),
      })
      : r.fallback())
  await page.route((u) => u.pathname === `/api/v1/projects/${KEY}/issues/${NUM}/watchers`, (r) => r.fulfill({ json: watchers }))
  for (const sub of ['labels', 'attachments', 'children']) {
    await page.route((u) => u.pathname === `/api/v1/projects/${KEY}/issues/${NUM}/${sub}`, (r) => r.fulfill({ json: [] }))
  }
}

function wikiSpace(role: WikiRole): WikiSpace {
  return { id: 1, type: 'PERSONAL', name: '내 위키', ownerId: 1, role, createdAt: '2026-06-01T00:00:00Z' }
}
const WIKI_PAGE: WikiPageDetail = {
  id: 100, spaceId: 1, parentId: null, title: '모바일 개편 메모', body: '', version: 1,
  updatedBy: 1, updatedAt: '2026-06-01T00:00:00Z', aiLastUsedAt: '2026-06-01T00:00:00Z', aiLastAction: 'draft',
}
async function stubWiki(page: Page, role: WikiRole = 'OWNER') {
  await page.route((u) => u.pathname === '/api/v1/wiki/spaces', (r) => r.fulfill({ json: [wikiSpace(role)] }))
  await page.route((u) => u.pathname === '/api/v1/wiki/spaces/1/pages', (r) =>
    r.fulfill({ json: [{ id: 100, parentId: null, title: WIKI_PAGE.title, position: 0, aiLastUsedAt: WIKI_PAGE.aiLastUsedAt }] }))
  await page.route((u) => u.pathname === '/api/v1/wiki/pages/100', (r) => r.fulfill({ json: WIKI_PAGE }))
}

// 노트 페이지 하나로 이어 본다 — 헤더 표식·한 줄 헤더(C1·R1, u2 의 「노트 페이지 헤더 한 줄」 포함), ⋯ 메뉴 맨 위 AI 작성 묶음(R1),
// AI 작성 실행 중 헤더 스피너(R1)가 같은 화면·같은 스텁이라 goto 를 한 번만 한다. 편집 가능 여부가 동기화 서버 연결에 달려 @platform 도 단다.
test('R1 노트: "AI 생성" 표식·한 줄 헤더(✦ 하나), ⋯ 메뉴 맨 위 "AI 작성" 묶음(편집 권한이면 활성), 실행 중 헤더 스피너', { tag: ['@layout', '@platform'] }, async ({ authenticatedPage: page }) => {
  await stubWiki(page)
  // 응답을 끝내지 않아 생성 중 상태를 유지한다.
  await page.route('**/api/v1/wiki/pages/*/ai', () => {})
  await page.goto('/wiki/spaces/1/pages/100')
  const header = page.getByTestId('wiki-page-header')
  const badge = header.getByTestId('wiki-page-ai-attribution-badge')
  await expect(badge).toBeVisible()
  await expect(badge).toContainText('AI 생성')
  // 한 줄 헤더 — 레이아웃 뒤로가기 바와 두 줄로 쌓이지 않는다(뒤로가기 하나, 헤더 안에 ‹).
  await expect.soft(page.getByTestId('mobile-back')).toHaveCount(1)
  await expect.soft(header.getByTestId('mobile-back')).toBeVisible()
  // 제목 텍스트·높이는 그대로(표식은 h1 밖).
  await expect.soft(header.getByTestId('mobile-back-title')).toHaveText(WIKI_PAGE.title)
  expect.soft((await header.boundingBox())!.height, '헤더 높이').toBeLessThanOrEqual(57)
  // 표식은 제목 바로 뒤(8px 이내).
  const t = (await header.getByTestId('mobile-back-title').boundingBox())!
  const b = (await badge.boundingBox())!
  expect.soft(b.x - (t.x + t.width), '표식과 제목 간격').toBeLessThanOrEqual(8)
  // 헤더 안 AI 아이콘은 ✦(어시스턴트)뿐 — AI ▾ 생성 버튼·표식 아이콘 없음.
  await expect.soft(header.getByTestId('wiki-ai-header-button')).toHaveCount(0)
  await expect.soft(badge.locator('svg')).toHaveCount(0)
  await expect.soft(header.getByTestId('mobile-back-ai')).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await expect(header.getByTestId('wiki-ai-header-busy')).toHaveCount(0)

  // ⋯ 메뉴(44px 터치 타깃) 맨 위 "AI 작성" 묶음 — 편집 권한이면 활성.
  const menuButton = header.getByRole('button', { name: '페이지 메뉴' })
  expect.soft((await menuButton.boundingBox())!.height, '페이지 메뉴 44px').toBeGreaterThanOrEqual(44)
  await menuButton.click()
  const menu = page.getByRole('menu')
  await expect(menu.getByText('AI 작성')).toBeVisible()
  const first = menu.getByRole('menuitem').first()
  await expect.soft(first).toHaveAttribute('data-testid', 'wiki-ai-header-draft')
  await expect.soft(first).not.toHaveAttribute('data-disabled', /.*/)
  await expect.soft(page.getByTestId('wiki-ai-menu-reason')).toHaveCount(0)
  // 기존 항목(소스·삭제)은 그 아래에 그대로.
  await expect.soft(page.getByTestId('wiki-menu-source')).toBeVisible()

  // AI 작성을 실행하면 헤더에 생성 중 스피너가 남는다(AI ▾ 가 메뉴로 들어간 뒤에도).
  await page.getByTestId('wiki-ai-header-continue').click()
  await expect(header.getByTestId('wiki-ai-header-busy')).toBeVisible()
})

test('R1 노트(읽기 전용): AI 작성 항목은 비활성, 사유는 흐리지 않은 글자로 보인다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await stubWiki(page, 'VIEWER')
  await page.goto('/wiki/spaces/1/pages/100')
  await page.getByTestId('wiki-page-header').getByRole('button', { name: '페이지 메뉴' }).click()
  const reason = page.getByTestId('wiki-ai-menu-reason')
  await expect(reason).toContainText('읽기 전용')
  expect(await reason.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
  await expect(page.getByTestId('wiki-ai-header-draft')).toHaveAttribute('data-disabled', '')
})

test('C2 ⋯ 메뉴 항목이 연 다이얼로그 안의 ↓ 키는 메뉴가 가로채지 않는다(preventDefault 없음)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await stubIssueDetail(page)
  await page.goto(`/projects/${KEY}/issues/${NUM}`)
  await page.getByTestId('mobile-header-more').click()
  await page.getByTestId('issue-delete').click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true)
  // dispatchEvent 는 누군가 preventDefault 하면 false 를 돌려준다.
  const notPrevented = await page.evaluate(() =>
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  expect(notPrevented).toBe(true)
})

test('C3·R7 프로젝트 머리의 설정: 항목이 하나라 ⋯ 없이 헤더에 인라인 링크(버튼 중첩 없음, 44px) — WP-1477', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.route(`**/api/v1/projects/${KEY}`, (r) => r.fulfill({ json: createProject() }))
  await page.goto(`/projects/${KEY}`)
  // 사이클·버전·타임라인은 탭 줄로 옮겨 머리의 보조 항목은 설정 하나 — 한 항목은 메뉴 없이 바로 둔다(U3-R7).
  const inline = page.getByTestId('page-header').getByTestId('mobile-header-inline-action')
  await expect(inline).toBeVisible()
  await expect(page.getByTestId('mobile-header-more')).toHaveCount(0)
  // 링크 안에 버튼이 없다 — 항목당 포커스 한 번.
  await expect(inline.locator('a button')).toHaveCount(0)
  const item = inline.getByRole('link', { name: '설정' })
  expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect(await item.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px')
  await item.click()
  await expect(page).toHaveURL(new RegExp(`/projects/${KEY}/settings$`))
})

test('R2 헤더 없는 화면(/settings 목록)의 뒤로가기 바는 병합 상세 헤더와 같은 규격(56px·17px semibold h1)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.goto('/settings')
  const title = page.getByTestId('mobile-back-title')
  await expect(title).toBeVisible()
  expect(await title.evaluate((el) => el.tagName)).toBe('H1')
  expect(await title.evaluate((el) => getComputedStyle(el).fontSize)).toBe('17px')
  expect(await title.evaluate((el) => getComputedStyle(el).fontWeight)).toBe('600')
  const bar = title.locator('xpath=..')
  expect(Math.round((await bar.boundingBox())!.height)).toBe(56)
  await expect(bar.getByTestId('mobile-back-ai')).toBeVisible()
})

test('R3 탭 루트 헤더는 하단 구분선이 없다(PageHeader 탭 루트 = MobileListHeader)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubChat(page)
  await page.goto('/')
  const home = page.getByTestId('canvas-header')
  await expect(home).toBeVisible()
  expect(await home.evaluate((el) => getComputedStyle(el).borderBottomWidth)).toBe('0px')
  await page.goto('/chat')
  const list = page.getByTestId('mobile-list-header')
  await expect(list).toBeVisible()
  expect(await list.evaluate((el) => getComputedStyle(el).borderBottomWidth)).toBe('0px')
})

// WP-191: 탭 루트 큰 제목 헤더(ai-fs-root-header) 대신 시트 헤더 — "AI" 제목 + [대화 목록 ▾][＋][×].
// AI 탭 캡슐(닫힘/열림)·탭 루트 시트(×·보내기 40px)·시트 머리(R4)를 한 번 연 시트로 이어 본다 — 같은 / 화면·같은 시트라 goto·열기를 한 번만 한다(u2 에서 합침).
// WP-191: 탭 루트 시트에도 × 가 있다 — × 와 탭 전환 모두 닫기.
test('AI 탭 캡슐(닫힘 틴트·열림 그라데이션)과 탭 루트 AI 시트: "AI" 제목 + [대화 목록 ▾][＋] 44px, × 하나, 40px 원형 보내기, 입력 포커스 링은 AI 보라, 탭 전환으로 닫힘', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubChat(page)
  await page.goto('/')
  // 닫힘 = 옅은 틴트(그라데이션 없음), 열림 = 그라데이션.
  const capsule = page.getByTestId('mobile-tab-ai-capsule')
  const bgImage = () => capsule.evaluate((el) => getComputedStyle(el).backgroundImage)
  expect.soft(await bgImage(), '닫힘 캡슐 그라데이션 없음').toBe('none')
  expect.soft(await capsule.evaluate((el) => getComputedStyle(el).backgroundColor), '닫힘 캡슐 틴트').not.toBe('rgba(0, 0, 0, 0)')
  await page.getByTestId('mobile-tab-ai').click()
  const header = page.getByTestId('ai-sheet')
  await expect(header).toBeVisible()
  await expect.poll(bgImage).toContain('gradient')

  // 시트 머리(R4): "AI" 제목, 대화 목록·＋ 44px, ＋ 가 대화 목록 오른쪽, × 하나.
  await expect.soft(header.getByText('AI', { exact: true })).toBeVisible()
  const switcher = header.getByTestId('ai-sheet-session-switcher')
  await expect.soft(switcher).toHaveText('대화 목록')
  expect.soft(Math.round((await switcher.boundingBox())!.height), '대화 목록 44px').toBeGreaterThanOrEqual(44)
  const add = header.getByTestId('ai-sheet-new-session')
  expect.soft((await add.boundingBox())!.width, '＋ 폭 44px').toBeGreaterThanOrEqual(44)
  expect.soft((await add.boundingBox())!.height, '＋ 높이 44px').toBeGreaterThanOrEqual(44)
  expect.soft((await switcher.boundingBox())!.x, '＋ 는 대화 목록 오른쪽').toBeLessThan((await add.boundingBox())!.x)
  await expect.soft(page.getByTestId('ai-panel-close')).toHaveCount(1)

  // 입력: 안내 문구·단일 포커스 링(오프셋 띠 없음)·AI 보라 테두리, 40px 원형 보내기.
  const input = page.getByTestId('chat-input')
  await expect.soft(input).toHaveAttribute('placeholder', 'AI에게 요청…')
  await input.focus()
  expect.soft(await input.evaluate((el) => getComputedStyle(el).getPropertyValue('--tw-ring-offset-width')), '포커스 링 오프셋 없음').toMatch(/^0(px)?$/)
  const accent = await tokenColor(page, '--ai-accent')
  await expect.poll(() => input.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe(accent)
  const send = header.getByRole('button', { name: '보내기' })
  const sb = (await send.boundingBox())!
  expect.soft(Math.round(sb.width), '보내기 폭 40').toBe(40)
  expect.soft(Math.round(sb.height), '보내기 높이 40').toBe(40)
  expect.soft(await send.evaluate((el) => getComputedStyle(el).borderRadius), '보내기 원형').not.toBe('0px')
  await switcher.click()
  await expect(page.getByRole('menu', { name: '대화 목록' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await page.keyboard.press('Escape')

  // 다른 탭을 누르면 닫히고 그 탭으로 간다.
  await page.getByTestId('mobile-tab-chat').click()
  await expect(header).toHaveCount(0)
  await expect(page).toHaveURL(/\/chat$/)
})

test('R6 이슈 ⋯: 삭제는 빨간 글자, 구독 항목은 "구독하기" / "구독 중 · n명"', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubIssueDetail(page)
  await page.goto(`/projects/${KEY}/issues/${NUM}`)
  await page.getByTestId('mobile-header-more').click()
  const menu = page.getByTestId('mobile-header-more-menu')
  const del = menu.getByTestId('issue-delete')
  await expect(del).toBeVisible()
  expect(await del.evaluate((el) => getComputedStyle(el).color)).toBe(await tokenColor(page, '--destructive'))
  const watch = menu.getByTestId('watch-toggle')
  await expect(watch).toHaveText('구독하기')
  await expect(watch).toHaveAccessibleName('구독하기')
  // 토글 항목은 체크 메뉴 항목으로 알린다.
  await expect(watch).toHaveAttribute('role', 'menuitemcheckbox')
  await expect(watch).toHaveAttribute('aria-checked', 'false')
  // 꺼진 토글은 다른 항목과 같은 전경색·보통 굵기(켜짐 표시 없음, WP-368).
  const [look, fg] = await Promise.all([textLook(watch), tokenColor(page, '--foreground')])
  expect(look.color).toBe(fg)
  expect(look.fontWeight).not.toBe('600')
})

test('R6 이슈 ⋯(구독 중): "구독 중 · n명"', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // authenticatedPage 사용자 id 는 1 — 구독자 목록에 넣으면 구독 중.
  await stubIssueDetail(page, [{ userId: 1 }, { userId: 7 }])
  await page.goto(`/projects/${KEY}/issues/${NUM}`)
  await page.getByTestId('mobile-header-more').click()
  const watch = page.getByTestId('mobile-header-more-menu').getByTestId('watch-toggle')
  await expect(watch).toHaveText('구독 중 · 2명')
  await expect(watch).toHaveAttribute('aria-checked', 'true')
  // 켜진 토글은 메뉴가 버튼 배경·테두리를 걷어내도 primary 글자 + 굵게로 보인다(WP-368 — 예전엔 꺼짐과 똑같았다).
  const [look, primary] = await Promise.all([textLook(watch), tokenColor(page, '--primary')])
  expect(look).toEqual({ color: primary, fontWeight: '600' })
})

// WP-3328: 요청 중인 구독 단추는 요소 opacity 대신 글자색으로 옅어진다 — 메뉴·인라인의 색 규칙이 그 색을 덮어 평소와 똑같아 보인 적이 있어 실제 색을 잰다.
for (const c of [
  { name: '⋯ 메뉴 안(구독 전)', watching: false, single: false, token: '--foreground' },
  { name: '⋯ 메뉴 안(구독 중)', watching: true, single: false, token: '--primary' },
  { name: '항목이 하나뿐인 인라인', watching: false, single: true, token: '--primary' },
]) {
  test(`구독 처리 중에는 글자가 옅고 바탕이 없다(라이트·다크, 호버) — ${c.name}`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubIssueDetail(page, c.watching ? [{ userId: 1 }] : [])
    if (c.single) {
      // 삭제 권한이 없고 구성원도 아니면 보조 항목은 구독 하나 — ⋯ 없이 헤더에 바로 놓인다(U3-R7).
      await page.route(`**/api/v1/projects/${KEY}`, (r) => r.fulfill({ json: createProject({ viewerIsMember: false }) }))
      await page.route((u) => u.pathname === `/api/v1/projects/${KEY}/issues/${NUM}`, (r) =>
        r.fulfill({ json: { ...createIssueDetail({ summary: createIssue({ id: NUM, number: NUM }), comments: [], history: [] }), viewerCanDelete: false } }))
    }
    const held = gate()
    await page.route((u) => u.pathname === `/api/v1/projects/${KEY}/issues/${NUM}/watch`, async (r) => {
      await held.p
      await r.fulfill({ status: 204, body: '' })
    })
    await page.goto(`/projects/${KEY}/issues/${NUM}`)
    const more = page.getByTestId('mobile-header-more')
    const watch = page
      .getByTestId(c.single ? 'mobile-header-inline-action' : 'mobile-header-more-menu')
      .getByTestId('watch-toggle')
    if (!c.single) await more.click()
    await expect(watch).toHaveAttribute('aria-pressed', String(c.watching))
    await expect(watch).toHaveCSS('color', await tokenColor(page, c.token))
    await watch.click()
    // 누르면 메뉴가 닫힌다 — 다시 열어 처리 중인 모양을 본다.
    if (!c.single) await more.click()
    await expect(watch).toHaveAttribute('aria-disabled', 'true')
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      await expectTheme(page, theme)
      await page.mouse.move(0, 0)
      await expect(watch).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      await watch.hover()
      await expect(watch).toHaveCSS('color', await tokenColor(page, c.token, 50))
      await expect(watch).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    }

    held.release()
    await expect(watch).not.toHaveAttribute('aria-disabled', 'true')
    await expect(watch).toHaveCSS('color', await tokenColor(page, c.token))
  })
}

test('R7 ⋯ 에 담길 항목이 하나뿐이면 ⋯ 없이 헤더에 바로 둔다(메일 설정 "계정 추가")', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [])
  await page.goto('/settings/mail')
  const header = page.getByTestId('page-header')
  await expect(header.getByTestId('mobile-back-title')).toBeVisible()
  await expect(header.getByTestId('mobile-header-more')).toHaveCount(0)
  const add = header.getByTestId('mail-add-trigger')
  await expect(add).toBeVisible()
  expect((await add.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  // 메뉴 의미(role) 없이 일반 버튼.
  await expect(add).not.toHaveAttribute('role', /.*/)
  await add.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('R8 📌 배지 터치 영역은 44px — 위·오른쪽으로만 넓어지고 아이콘(앱 열기) 영역은 가리지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubChat(page)
  await page.goto('/apps')
  const badge = page.getByTestId('apps-pinned-chat')
  const tile = page.getByTestId('apps-app-chat')
  const bb = (await badge.boundingBox())!
  const size = await badge.evaluate((el) => {
    const s = getComputedStyle(el, '::after')
    return [s.width, s.height]
  })
  expect(size).toEqual(['44px', '44px'])
  const hit = (x: number, y: number) =>
    page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('[data-testid]')?.getAttribute('data-testid'), [x, y])
  // 배지의 왼쪽 아래 모서리 기준 44px 정사각형 — 오른쪽 위 끝도 배지.
  expect(await hit(bb.x + 42, bb.y + bb.height - 42)).toBe('apps-pinned-chat')
  // 아이콘 가운데는 여전히 앱 열기.
  const icon = (await tile.locator('span').first().boundingBox())!
  expect(await hit(icon.x + icon.width / 2, icon.y + icon.height / 2)).toBe('apps-app-chat')
  // 아이콘 왼쪽 아래(배지에서 먼 쪽)도 앱.
  expect(await hit(icon.x + 6, icon.y + icon.height - 6)).toBe('apps-app-chat')
  await expectNoHorizontalOverflow(page)
})

/** 빈 상태 묶음(아이콘~설명)의 세로 중심이 화면 영역 가운데보다 위(0~80px)에 있는지 + 제목 규격. */
async function expectEmptyStateSpec(page: Page, testId: string) {
  const empty = page.getByTestId(testId)
  await expect(empty).toBeVisible()
  const box = (await empty.boundingBox())!
  const icon = (await empty.locator('svg').first().boundingBox())!
  const lastP = (await empty.locator('p').last().boundingBox())!
  const contentMid = (icon.y + lastP.y + lastP.height) / 2
  const areaMid = box.y + box.height / 2
  expect(areaMid - contentMid).toBeGreaterThan(0)
  expect(areaMid - contentMid).toBeLessThanOrEqual(80)
  expect(Math.round(icon.width)).toBe(48)
  expect(await empty.locator('p').first().evaluate((el) => getComputedStyle(el).fontSize)).toBe('17px')
  return areaMid - contentMid
}

test('R11 빈 상태 규격 공유: 알림 없음·메일 계정 없음이 같은 크기·같은 위치(가운데보다 살짝 위)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockApi(page, 'GET', '/api/v1/notifications', [])
  await mockApi(page, 'GET', '/api/v1/notifications/unread-count', { count: 0 })
  await page.goto('/notifications')
  const a = await expectEmptyStateSpec(page, 'inbox-empty')
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [])
  await page.goto('/mail')
  const b = await expectEmptyStateSpec(page, 'mail-empty-accounts')
  // 같은 오프셋 규칙(pb-16) — 내용 높이 차(버튼 유무)만큼만 다르다.
  expect(Math.abs(a - b)).toBeLessThanOrEqual(40)
  // 메일 계정 없음의 연결 버튼은 44px 터치 규격이고 메일 설정으로 이동한다(headers-nav 에서 합침).
  const cta = page.getByTestId('mail-connect-account')
  expect((await cta.boundingBox())!.height, '연결 버튼 44px').toBeGreaterThanOrEqual(44)
  await cta.click()
  await expect(page).toHaveURL(/\/settings\/mail$/)
})

test('R5 목록 머리말: 노트 "페이지"·드라이브 "공간" 이 채팅 "채널" 과 같은 왼쪽 선, ＋ 는 본문색 16px 급', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubChat(page)
  await page.goto('/chat')
  const list = page.getByTestId('mobile-module-list')
  const labelX = async (text: string) => Math.round((await list.getByText(text, { exact: true }).boundingBox())!.x)
  const chatX = await labelX('채널')
  const fg = await tokenColor(page, '--foreground')
  await stubWiki(page)
  await page.goto('/wiki')
  await expect(list.getByText('페이지', { exact: true })).toBeVisible()
  expect(await labelX('페이지')).toBe(chatX)
  const plus = list.getByRole('button', { name: '새 페이지' })
  expect(await plus.evaluate((el) => getComputedStyle(el).color)).toBe(fg)
  expect(Math.round((await plus.boundingBox())!.width)).toBe(24)
  await mockApi(page, 'GET', '/api/v1/drive/spaces', [])
  await page.goto('/drive')
  await expect(list.getByText('공간', { exact: true })).toBeVisible()
  expect(await labelX('공간')).toBe(chatX)
  expect(await list.getByRole('button', { name: '팀 공간 만들기' }).evaluate((el) => getComputedStyle(el).color)).toBe(fg)
  const att = list.getByTestId('drive-nav-attachments')
  expect(await att.evaluate((el) => getComputedStyle(el).color)).toBe(fg)
  expect(await att.evaluate((el) => getComputedStyle(el).fontSize)).toBe('14px')
  await expectNoHorizontalOverflow(page)
})
