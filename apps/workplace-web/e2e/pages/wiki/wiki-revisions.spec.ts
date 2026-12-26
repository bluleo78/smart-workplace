// 목록(날짜 묶음·현재 버전·✦·선택 표시·닫기)과 뒤로 가기(미리보기 → 목록 → 노트)는 src/pages/wiki/wikiPage.test.tsx 가 지킨다(WP-983).
// 복원 거절(403)·복원 버튼 유무(canRestore)·AI 작성 중 판 고르기 막힘·wiki.page.updated 목록 갱신·변경 표시(토글·표 셀·멘션 라벨)는
// src/components/wiki/WikiRevisionLayer.test.tsx · WikiRevisionPreview.test.tsx 가 지킨다(WP-2429).
// 여기 남은 것은 라이브 문서(동기화 서버)·실제 에디터 상태와 이어지는 시나리오(@platform)와 기하(@wiring)다 —
// 에디터 상태 → 버전 기록 배선(편집 가능 → 복원 버튼, AI 작성 중 → 판 고르기 막힘, 미리보기 → 에디터 inert·헤더 AI 버튼)도 여기서 본다.
import type { Page } from '@playwright/test'

import { AWAY_TOAST_MS } from '../../../src/lib/collab/collabResume'
import { expect, test } from '../../fixtures/auth.fixture'
import { applyCollabMarkdown, changeCollabRole, leaveAllCollabPeers, readCollabMarkdown, setPageVisibility, typeAtEnd } from '../../fixtures/collab'
import { KIM } from '../../fixtures/presence'
import { expectStays } from '../../fixtures/wait'
import { mockWikiPageEditor, mockWikiRevisions } from '../../fixtures/wiki-mock'
import { REVISION_DETAILS as DETAILS, REVISION_LIST as LIST, REVISION_LIVE as LIVE, REVISION_NOW as NOW, REVISION_PAGE_ID as PAGE_ID, REVISION_SPACE_ID as SPACE_ID, REVISION_TITLE as TITLE, openRevisionHistory as openHistory, revisionItem as revItem, revisionRow as revRow, revisionPagePath as pagePath, revisionPreview as preview, revisionShot as shot } from '../../fixtures/wiki-revisions'

// 노트 버전 기록(WP-282) 데스크톱 — 헤더 ⋯ → 버전 기록 패널, 판 미리보기(변경 표시), 복원, 복귀 토스트 "변경 보기".
// 버전 기록 API 는 route 목(mockWikiRevisions), 본문 동기화는 테스트 모드 동기화 서버(실서버)다. 데이터는 fixtures/wiki-revisions(모바일 spec 과 공용).
// 날짜 묶음("오늘"·"어제")과 HH:mm 이 머신 시간대·실행 시각에 흔들리지 않게 시간대를 고정하고 시계를 NOW 에서 시작한다.
test.use({ timezoneId: 'Asia/Seoul' })

const panel = (p: Page) => p.getByTestId('wiki-revision-panel')
const bar = (p: Page) => p.getByTestId('wiki-revision-bar')

test.afterEach(() => leaveAllCollabPeers())

// 버전 기록 행 안의 사람 카드(WP-1768) — 행 전체를 덮는 고르기 버튼 위에 이름 트리거가 떠 있는 겹침이 실제 레이아웃에서 맞는지(@wiring).
// 이름을 누르면 카드만 열리고 판은 골라지지 않으며, 이름 밖(시각)을 누르면 그 판이 골라진다.
test.describe('노트 버전 기록 — 사람 카드', { tag: '@wiring' }, () => {
  test('편집자 이름을 누르면 카드만 열리고, 이름 밖(시각)을 누르면 판이 골라진다', async ({ authenticatedPage: a }) => {
    await mockWikiPageEditor(a, { spaceId: SPACE_ID, pageId: PAGE_ID, title: TITLE, body: LIVE })
    await mockWikiRevisions(a, { pageId: PAGE_ID, list: LIST, details: DETAILS })
    // 사람 카드가 열릴 때 받는 프로필·연락처·메일 계정.
    const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    await a.route((u) => u.pathname === `/api/v1/members/${KIM.id}`, (r) =>
      r.fulfill(json({ userId: KIM.id, username: 'kim', name: KIM.name, email: 'kim@example.com', title: null, kind: 'HUMAN', active: true, membershipRole: 'MEMBER', membershipStatus: 'ACTIVE', department: null })))
    await a.route((u) => u.pathname === `/api/v1/contacts/members/${KIM.id}`, (r) =>
      r.fulfill(json({ userId: KIM.id, name: KIM.name, groups: [] })))
    await a.route((u) => u.pathname === '/api/v1/mail/accounts', (r) => r.fulfill(json([])))
    await a.clock.install({ time: NOW })
    await a.goto(pagePath)
    await openHistory(a)

    // 1) 이름 클릭 → 카드가 열리고 그 판은 골라지지 않는다(뒤의 고르기 버튼이 클릭을 받지 않는다).
    await revRow(a, 5).getByTestId(`person-card-trigger-${KIM.id}`).click()
    await expect(a.getByTestId('person-card')).toBeVisible()
    await expect(revItem(a, 5)).not.toHaveAttribute('aria-current', 'true')
    await expect(bar(a)).toHaveCount(0)

    // 2) Esc 로 카드를 닫는다.
    await a.keyboard.press('Escape')
    await expect(a.getByTestId('person-card')).toHaveCount(0)

    // 3) 같은 행의 이름 밖(시각 글자)을 누르면 판이 골라진다. 내용 칸이 pointer-events-none 이라 Playwright 의 요소 클릭 대신 좌표로 누른다.
    const time = revRow(a, 5).getByText('14:05').first()
    const box = await time.boundingBox()
    await a.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await expect(revItem(a, 5)).toHaveAttribute('aria-current', 'true')
    await expect(bar(a)).toContainText('14:05 버전 미리보기')
  })
})

// 닫으면 누른 ✕ 가 패널과 함께 사라진다(WP-3555) — 초점이 ⋯ 로 돌아오고, 마우스로 닫았을 땐 링이 뜨지 않는지(:focus-visible)는 실제 브라우저만 안다.
test.describe('노트 버전 기록 — 닫힘 초점', { tag: '@input' }, () => {
  test('키보드로 열고 ✕ 로 닫으면 초점이 페이지 메뉴로 돌아오고, 마우스로 닫으면 초점 링이 뜨지 않는다', async ({ authenticatedPage: a }) => {
    await mockWikiPageEditor(a, { spaceId: SPACE_ID, pageId: PAGE_ID, title: TITLE, body: LIVE })
    await mockWikiRevisions(a, { pageId: PAGE_ID, list: LIST, details: DETAILS })
    await a.clock.install({ time: NOW })
    await a.goto(pagePath)
    await expect(a.locator('.ProseMirror')).toContainText('Yjs 로 간다')
    const menu = a.getByTestId('wiki-page-header').getByRole('button', { name: '페이지 메뉴' })
    const history = a.getByTestId('wiki-menu-history')
    const close = a.getByTestId('wiki-revision-panel-close')

    await menu.focus()
    await a.keyboard.press('Enter')
    // 메뉴가 첫 항목에 초점을 준 뒤에 옮긴다 — 끝(페이지 삭제)에서 한 칸 위가 「버전 기록」.
    await expect(a.getByRole('menu').locator(':focus')).toHaveCount(1)
    await a.keyboard.press('End')
    // Radix 는 화살표·End 의 초점 이동을 타이머로 미룬다 — 옮겨진 뒤에 다음 키를 누른다.
    await expect(a.getByTestId('wiki-menu-delete')).toBeFocused()
    await a.keyboard.press('ArrowUp')
    await expect(history).toBeFocused()
    await a.keyboard.press('Enter')
    await expect(panel(a)).toBeVisible()
    await close.focus()
    await a.keyboard.press('Enter')
    await expect(panel(a)).toHaveCount(0)
    await expect(menu).toBeFocused()
    // 다음 Tab 이 화면 처음(「본문 바로가기」)으로 돌아가지 않고 ⋯ 다음 칸으로 이어진다.
    await a.keyboard.press('Tab')
    await expect(a.getByRole('textbox', { name: '페이지 제목' })).toBeFocused()

    await openHistory(a)
    await close.click()
    await expect(panel(a)).toHaveCount(0)
    await expect(menu).toBeFocused()
    expect(await menu.evaluate((el) => el.matches(':focus-visible'))).toBe(false)
  })

  test('미리보기만 닫으면 초점이 보던 판의 줄로 돌아오고, 마우스로 닫으면 초점 링이 뜨지 않는다', async ({ authenticatedPage: a }) => {
    await mockWikiPageEditor(a, { spaceId: SPACE_ID, pageId: PAGE_ID, title: TITLE, body: LIVE })
    await mockWikiRevisions(a, { pageId: PAGE_ID, list: LIST, details: DETAILS })
    await a.clock.install({ time: NOW })
    await a.goto(pagePath)
    await openHistory(a)

    await revItem(a, 4).focus()
    await a.keyboard.press('Enter')
    await expect(bar(a)).toBeVisible()
    await a.getByTestId('wiki-revision-close').focus()
    await a.keyboard.press('Enter')
    await expect(bar(a)).toHaveCount(0)
    await expect(panel(a)).toBeVisible()
    await expect(revItem(a, 4)).toBeFocused()

    await revItem(a, 5).click()
    await a.getByTestId('wiki-revision-close').click()
    await expect(bar(a)).toHaveCount(0)
    await expect(revItem(a, 5)).toBeFocused()
    expect(await revItem(a, 5).evaluate((el) => el.matches(':focus-visible'))).toBe(false)
  })
})

test.describe('노트 버전 기록', { tag: '@platform' }, () => {

  test('판을 고르면 읽기 전용 미리보기가 에디터를 가리고 헤더 AI 작성을 막으며, 좁은 폭에서도 바 문구가 잘리지 않고, 현재 버전으로 돌아간다', async ({ authenticatedPage: a }) => {
    await mockWikiPageEditor(a, { spaceId: SPACE_ID, pageId: PAGE_ID, title: TITLE, body: LIVE })
    await mockWikiRevisions(a, { pageId: PAGE_ID, list: LIST, details: DETAILS })
    await a.clock.install({ time: NOW })
    await a.goto(pagePath)
    await openHistory(a)

    await revItem(a, 5).click()
    await expect(bar(a)).toContainText('10월 7일 14:05 버전 미리보기 — 읽기 전용')
    await expect(revItem(a, 5)).toHaveAttribute('aria-current', 'true')
    await expect(preview(a).locator('h1')).toHaveText(TITLE)
    await expect(preview(a)).toContainText('모바일 이슈 상세는 다음 사이클로 이월한다.')
    // 편집기는 마운트된 채 가려진다(inert) — 미리보기는 편집할 수 없다.
    await expect(a.getByTestId('wiki-editor-scroll')).toHaveAttribute('inert', '')
    await expect(preview(a).locator('[contenteditable="true"]')).toHaveCount(0)
    // 헤더 AI 작성도 막힌다 — 결과가 가려진 라이브 노트에 보이지 않게 들어가지 않도록.
    const aiButton = a.getByTestId('wiki-ai-header-button')
    await expect(aiButton).toHaveAttribute('aria-disabled', 'true')
    await aiButton.hover()
    // Radix 툴팁은 스크린리더용 사본을 함께 그려 같은 문구가 두 번 들어 있다.
    await expect(a.getByTestId('wiki-ai-header-reason')).toContainText('버전 미리보기 중에는 AI 작성을 사용할 수 없습니다')
    await a.mouse.move(600, 500)
    await a.keyboard.press('Escape')
    await expect(a.getByTestId('wiki-ai-header-reason')).toHaveCount(0)

    // 변경 표시의 내용(삭제·추가 글자·토글)은 WikiRevisionLayer.test.tsx 가 본다 — 여기선 실제 CSS 로 칠해졌는지(스크린샷용)만 확인한다.
    await expect(preview(a).locator('.wiki-diff-removed').first()).toBeVisible()
    await shot(a, 'desktop-preview-diff-light')
    await a.emulateMedia({ colorScheme: 'dark' })
    await shot(a, 'desktop-preview-diff-dark')
    await a.emulateMedia({ colorScheme: 'light' })
    // 데스크톱 최소 폭(1024px) — 노트 칸이 좁아도 바 문구(시각)가 잘리지 않는다.
    await a.setViewportSize({ width: 1024, height: 720 })
    await expect(a.getByTestId('wiki-revision-bar-label')).toBeVisible()
    await expect
      .poll(() => a.getByTestId('wiki-revision-bar-label').evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBe(true)
    await shot(a, 'desktop-preview-diff-1024')
    await a.setViewportSize({ width: 1280, height: 720 })

    // 현재 버전 → 미리보기 해제, 패널은 남는다.
    await revItem(a, 'current').click()
    await expect(bar(a)).toHaveCount(0)
    await expect(preview(a)).toHaveCount(0)
    await expect(panel(a)).toBeVisible()
    await expect(a.getByTestId('wiki-editor-scroll')).not.toHaveAttribute('inert', /.*/)
    await expect(a.getByTestId('wiki-ai-header-button')).toHaveAttribute('aria-disabled', 'false')
    await expect(a.locator('.ProseMirror')).toContainText('배포 체크리스트에 인그레스 타임아웃을 추가한다.')
  })

  test('복원하면 토스트 후 미리보기가 닫히고, 같은 노트를 연 다른 화면에도 복원 본문이 바로 보인다', async ({
    authenticatedPage: a,
    newAuthedPage,
    collabNs,
  }) => {
    const opts = { spaceId: SPACE_ID, pageId: PAGE_ID, title: TITLE, body: LIVE }
    await mockWikiPageEditor(a, opts)
    const { restores } = await mockWikiRevisions(a, {
      pageId: PAGE_ID,
      list: LIST,
      details: DETAILS,
      // 실서버 복원과 같게 동기화 서버에 그 판 본문을 통째로 적용한다(replace).
      onRestore: async (_v, body) => {
        await applyCollabMarkdown(collabNs, PAGE_ID, { body, ai: false })
      },
    })
    const b = await newAuthedPage()
    await mockWikiPageEditor(b, { ...opts, seed: false })
    await a.clock.install({ time: NOW })
    await a.goto(pagePath)
    await b.goto(pagePath)
    await expect(b.locator('.ProseMirror')).toContainText('Yjs 로 간다')

    await openHistory(a)
    await revItem(a, 4).click()
    await expect(preview(a)).toContainText('아직 정하지 않았')
    await a.getByTestId('wiki-revision-restore').click()

    await expect(a.getByText('11:20 버전으로 복원했어요')).toBeVisible()
    await restores.waitFor(1)
    expect(restores.urls()[0].pathname).toBe(`/api/v1/wiki/pages/${PAGE_ID}/revisions/4/restore`)
    // 미리보기는 닫히고 패널은 남아, 새로 받은 목록에 "복원 전" 판이 보인다.
    await expect(bar(a)).toHaveCount(0)
    await expect(panel(a)).toBeVisible()
    await expect(revRow(a, 7)).toContainText('복원 전')
    await expect(revItem(a, 'current')).toHaveAttribute('aria-current', 'true')
    // 누른 복원 단추가 바와 함께 사라져도 초점은 복원한 판의 줄에 남는다(WP-3555).
    await expect(revItem(a, 4)).toBeFocused()
    // 접속 중인 다른 화면과 내 에디터 모두 복원 본문.
    await expect(b.locator('.ProseMirror')).toContainText('아직 정하지 않았다.')
    await expect(b.locator('.ProseMirror')).not.toContainText('Yjs 로 간다')
    await expect(a.locator('.ProseMirror')).toContainText('아직 정하지 않았다.')
    expect(await readCollabMarkdown(collabNs, PAGE_ID)).toContain('아직 정하지 않았다.')
  })

  test('본문에 커서를 둔 채 미리보기로 들어가도(앞으로 가기) 키 입력이 가려진 노트에 들어가지 않는다', async ({ authenticatedPage: a, collabNs }) => {
    await mockWikiPageEditor(a, { spaceId: SPACE_ID, pageId: PAGE_ID, title: TITLE, body: LIVE })
    await mockWikiRevisions(a, { pageId: PAGE_ID, list: LIST, details: DETAILS })
    await a.clock.install({ time: NOW })
    await a.goto(pagePath)
    // 미리보기 주소를 한 번 만들고 뒤로 — 다음 진입은 패널 항목을 누르지 않는 히스토리 이동이다(포커스가 본문에 남는 경로).
    await openHistory(a)
    await revItem(a, 5).click()
    await expect(bar(a)).toBeVisible()
    await a.goBack()
    await expect(bar(a)).toHaveCount(0)
    await a.locator('.ProseMirror p', { hasText: '이월한다.' }).click()
    await expect.poll(() => a.evaluate(() => document.activeElement?.closest('.ProseMirror') != null)).toBe(true)

    await a.goForward()
    await expect(bar(a)).toBeVisible()
    // 가려진 에디터에서 포커스가 빠졌다.
    await expect.poll(() => a.evaluate(() => document.activeElement?.closest('.ProseMirror') != null)).toBe(false)
    const before = await readCollabMarkdown(collabNs, PAGE_ID)
    await a.keyboard.type('xyz')
    // 부재 확인 — 입력이 동기화 서버까지 가는 시간(디바운스 없음, 수십 ms) 동안 본문이 그대로인지 지켜본다.
    await expectStays(a, () => readCollabMarkdown(collabNs, PAGE_ID), before, { ms: 800 })
    await expect(a.getByTestId('wiki-editor-scroll').locator('.ProseMirror')).not.toContainText('xyz')
  })

  test('에디터가 AI 작성 중이면 버전 기록의 이전 버전이 막힌다', async ({ authenticatedPage: a }) => {
    await mockWikiPageEditor(a, { spaceId: SPACE_ID, pageId: PAGE_ID, title: TITLE, body: LIVE })
    await mockWikiRevisions(a, { pageId: PAGE_ID, list: LIST, details: DETAILS })
    // /ai 시작 → correlationId. 결과 스트림(/events)은 끝까지 보내지 않아 생성 중인 채로 둔다.
    await a.route('**/api/v1/wiki/pages/*/ai', (route) =>
      route.request().method() === 'POST' ? route.fulfill({ json: { correlationId: 'corr-rev' } }) : route.fallback(),
    )
    await a.route('**/api/v1/events', () => new Promise<void>(() => {}))
    await a.clock.install({ time: NOW })
    await a.goto(pagePath)
    await typeAtEnd(a, '이월한다.', '/')
    await a.getByTestId('wiki-slash-option-continue').click()
    await expect(a.getByTestId('wiki-ai-busy')).toBeVisible()

    await openHistory(a)
    await expect(a.getByTestId('wiki-revision-blocked')).toHaveText('AI 작성 중에는 이전 버전을 볼 수 없습니다')
    // 막힘의 세부(aria-description·눌러도 rev 주소 없음)는 WikiRevisionLayer.test.tsx — 여기선 에디터의 AI 작성 중 상태가 막힘으로 이어지는 배선만 본다.
    await expect(revItem(a, 5)).toBeDisabled()
    await expect(revItem(a, 'current')).toBeEnabled()
  })

  test('미리보기 중 뷰어가 되면 복원 버튼이 사라지고, 접근을 잃으면 패널·미리보기가 닫히고 ⋯ 에 버전 기록이 없다', async ({ authenticatedPage: a, collabNs }) => {
    await mockWikiPageEditor(a, { spaceId: SPACE_ID, pageId: PAGE_ID, title: TITLE, body: LIVE })
    await mockWikiRevisions(a, { pageId: PAGE_ID, list: LIST, details: DETAILS })
    await a.clock.install({ time: NOW })
    await a.goto(pagePath)
    await openHistory(a)
    await revItem(a, 5).click()
    await expect(bar(a)).toBeVisible()
    // 편집 권한이 있으면 복원 버튼이 보이고, 뷰어로 바뀌면 사라진다(미리보기·닫기는 남는다) — 역할 → canRestore 배선.
    await expect(a.getByTestId('wiki-revision-restore')).toBeVisible()
    await changeCollabRole(collabNs, PAGE_ID, 'VIEWER')
    await expect(a.getByTestId('wiki-revision-restore')).toHaveCount(0)
    await expect(a.getByTestId('wiki-revision-close')).toBeVisible()
    await expect(bar(a)).toBeVisible()

    await changeCollabRole(collabNs, PAGE_ID, 'NONE')
    await expect(a.getByTestId('wiki-sync-status')).toHaveAttribute('data-status', 'forbidden')
    await expect(panel(a)).toHaveCount(0)
    await expect(bar(a)).toHaveCount(0)
    await expect(a).not.toHaveURL(/history=|rev=/)
    await a.getByTestId('wiki-page-header').getByRole('button', { name: '페이지 메뉴' }).click()
    await expect(a.getByTestId('wiki-menu-source')).toBeVisible()
    await expect(a.getByTestId('wiki-menu-history')).toHaveCount(0)
  })

  test('미리보기 중 다른 사람이 고쳐도 미리보기는 그대로이고, 닫으면 에디터에 그 수정이 보인다(연결 유지)', async ({
    authenticatedPage: a,
    collabNs,
  }) => {
    await mockWikiPageEditor(a, { spaceId: SPACE_ID, pageId: PAGE_ID, title: TITLE, body: LIVE })
    await mockWikiRevisions(a, { pageId: PAGE_ID, list: LIST, details: DETAILS })
    await a.clock.install({ time: NOW })
    await a.goto(pagePath)
    await openHistory(a)
    // 맨 위 판 — 비교 대상은 고른 순간의 라이브 문서 스냅샷이라, 지금은 차이가 없다.
    await revItem(a, 6).click()
    await expect(preview(a)).toContainText('Yjs 로 간다')
    await expect(preview(a).locator('.wiki-diff-added, .wiki-diff-removed')).toHaveCount(0)

    await applyCollabMarkdown(collabNs, PAGE_ID, { baseBody: LIVE, body: `${LIVE}\n\n피어가 추가한 문단`, ai: false })
    // 가려진 에디터는 연결된 채 원격 수정을 받는다.
    await expect(a.getByTestId('wiki-editor-scroll').locator('.ProseMirror')).toContainText('피어가 추가한 문단')
    // 미리보기와 그 변경 표시는 스냅샷 기준이라 바뀌지 않는다.
    await expect(preview(a)).not.toContainText('피어가 추가한 문단')
    await expect(preview(a).locator('.wiki-diff-added, .wiki-diff-removed')).toHaveCount(0)

    await a.getByTestId('wiki-revision-close').click()
    await expect(bar(a)).toHaveCount(0)
    await expect(a.locator('.ProseMirror')).toContainText('피어가 추가한 문단')
    await expect(a.getByTestId('wiki-sync-status')).toHaveAttribute('data-status', 'live')
  })

  test('복귀 토스트 "변경 보기"는 패널을 열고 최신 판을 변경 표시로 고른다', async ({ authenticatedPage: a, newAuthedPage }) => {
    const opts = { spaceId: SPACE_ID, pageId: PAGE_ID, title: TITLE, body: LIVE }
    await mockWikiPageEditor(a, opts)
    await mockWikiRevisions(a, { pageId: PAGE_ID, list: LIST, details: DETAILS })
    const b = await newAuthedPage({ user: KIM })
    await mockWikiPageEditor(b, { ...opts, seed: false })
    await a.clock.install({ time: NOW })
    await a.goto(pagePath)
    await b.goto(pagePath)
    // A 가 B 를 안다(누가 고쳤는지 셀 수 있다).
    await expect(a.getByTestId('wiki-presence')).toBeVisible()

    await setPageVisibility(a, 'hidden')
    await a.clock.fastForward(AWAY_TOAST_MS + 1000)
    // 데스크톱은 탭을 숨겨도 접속을 유지한다(onHidden 은 모바일 폭에서만 끊음). B 의 접속 표시 0 은 시계 점프로
    // @hocuspocus/provider 의 connectionChecker(messageReconnectTimeout 30초)가 소켓을 잠깐 닫는 부작용이라 기다리지 않는다.
    await typeAtEnd(b, '이월한다.', ' 김철수가 고침')
    // 동기화된 채 돌아오면 그 자리에서 비운 동안의 편집자를 세므로, B 의 수정이 A 문서에 들어온 뒤 돌아온다.
    await expect(a.locator('.ProseMirror')).toContainText('김철수가 고침')

    await setPageVisibility(a, 'visible')
    await expect(a.getByText('자리를 비운 동안 1명이 수정했어요')).toBeVisible()
    await a.getByRole('button', { name: '변경 보기' }).click()

    await expect(panel(a)).toBeVisible()
    await expect(revItem(a, 6)).toHaveAttribute('aria-current', 'true')
    await expect(bar(a)).toContainText('14:32 버전 미리보기')
    await expect(a.getByTestId('wiki-revision-diff-toggle')).toHaveAttribute('aria-checked', 'true')
    // 최신 판 대비 지금(돌아와 받은) 문서 — 자리 비운 사이 더해진 글자가 추가로 보인다.
    await expect.poll(() => preview(a).locator('.wiki-diff-added').allTextContents().then((t) => t.join(''))).toContain('김철수가 고침')
  })
})
