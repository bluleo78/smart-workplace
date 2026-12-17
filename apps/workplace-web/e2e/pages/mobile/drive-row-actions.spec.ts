// 모바일 드라이브 행 액션(WP-216) — 2줄 행, 행마다 ⋮ → 액션 시트, 길게 누르기 → 다중 선택 모드 + 하단 일괄 작업 바.
// 데스크톱 호버 액션은 터치로 열 수 없어(WP-207/208) 모바일에선 이 경로가 유일한 진입점이다.
// 브라우저가 있어야 판정되는 것만 남긴다 — 정지 시계 아래 이름 변경 선택 유지(@input), 선택 모드 체크박스 탭·길게 누르기 뒤 click 억제(미리보기 미열림)(@input),
// 업로드 진행(@platform), ⋮·하단 바·업로드 패널 위치(@layout), 터치 태블릿 폴더 이름 변경 포커스 복귀·⋯ 44px(@input·@layout),
// 공간 화면 배선 1건(@wiring).
// 시트 항목·다운로드 요청, 이름 변경 선택 범위·PATCH·취소 후 다시 열기, 선택 모드·일괄 DELETE, 공유·삭제·폴더 이름 변경 요청,
// 원본 유실·보관 공간 비활성, 행 탭 미리보기 주소, 태블릿 ⋯ 드롭다운·폴더 PATCH/DELETE 는 페이지 테스트
// src/pages/mobile/driveRowActions.test.tsx(휴대폰)·driveRowActionsTablet.test.tsx(터치 태블릿)가 지킨다(WP-971·WP-2432).
import type { Locator, Page } from '@playwright/test'

import { createFile, createFolder, createSpace, personalSpace } from '../../factories/drive.factory'
import { json, longPress, stubChannelMessages } from '../../fixtures/mobile-chat'
import { expect, test } from '../../fixtures/mobile.fixture'
import { pausePageClock } from '../../fixtures/touch'
import { expectStays, measureBox } from '../../fixtures/wait'

const SPACE_ID = 1
// 실데이터 폭 검증용 긴 이름.
const LONG_FILE = '2026_하반기_스마트워크플레이스_도입제안서_최종_검토반영_v3_고객사송부본.pdf'
const FOLDER = createFolder({ id: 10, name: '고객사별 견적 및 계약 검토 자료' })
const FILE = createFile({ id: 70, name: LONG_FILE, mimeType: 'application/pdf', category: 'PDF', sizeBytes: 4_400_000 })
const MISSING = createFile({ id: 71, name: '원본유실_회의록.docx', available: false })

async function stubDrive(page: Page, { archived = false } = {}) {
  await page.route((u) => u.pathname === '/api/v1/drive/spaces', (r) =>
    r.request().method() === 'GET' ? r.fulfill(json([personalSpace(), createSpace({ archived })])) : r.fallback())
  await page.route((u) => u.pathname === `/api/v1/drive/spaces/${SPACE_ID}`, (r) =>
    r.request().method() === 'GET' ? r.fulfill(json(createSpace({ archived }))) : r.fallback())
  await page.route((u) => u.pathname === `/api/v1/drive/spaces/${SPACE_ID}/items`, (r) =>
    r.request().method() === 'GET' ? r.fulfill(json({ folders: [FOLDER], files: [FILE, MISSING] })) : r.fallback())
  await page.route(/\/api\/v1\/drive\/files\/\d+\/thumbnail/, (r) => r.fulfill({ status: 404 }))
}

test.describe('모바일 드라이브 행 액션', () => {
  test('행은 이름 + 크기·수정일 둘째 줄 — 열 헤더·체크박스 없이 ⋮ 만 보인다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
    await stubDrive(page)
    await page.goto(`/drive/spaces/${SPACE_ID}`)
    const row = page.getByTestId('drive-row-file-70')
    await expect(row).toContainText(LONG_FILE)
    await expect(row).toContainText('4.2 MB')
    await expect(page.getByTestId('drive-row-folder-10')).toContainText('폴더 ·')
    await expect(page.getByTestId('drive-column-header')).toBeHidden()
    await expect(page.getByTestId('select-file-70')).toHaveCount(0)
    await expect(page.getByTestId('select-all')).toHaveCount(0)
    await expect(page.getByTestId('drive-row-more-file-70')).toBeVisible()
    // 긴 이름이 ⋮ 를 화면 밖으로 밀어내지 않는다(390px 폭).
    const more = (await page.getByTestId('drive-row-more-file-70').boundingBox())!
    expect(more.x + more.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    expect(more.height).toBeGreaterThanOrEqual(44)
  })

  // 이름 변경 칸의 선택 범위 — 파일 이름은 확장자(.pdf) 앞까지 선택된 채 열려야 한다.
  const STEM_SELECTION = [0, LONG_FILE.length - '.pdf'.length]
  const selectionOf = (input: Locator) => input.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])

  // 페이지 시계(타이머·rAF)를 멈춘 채 연다 — 처음 선택이 타이머·다음 프레임에 기대면 부하에서 사용자 입력보다 늦게 돈다.
  // 시계가 멈춰 있어도 열리자마자 확장자 앞까지 선택돼 있어야 한다.
  async function openRenameWithPausedClock(page: Page) {
    await stubDrive(page)
    await page.goto(`/drive/spaces/${SPACE_ID}`)
    await page.getByTestId('drive-row-more-file-70').tap()
    await pausePageClock(page)
    await page.getByTestId('mobile-action-rename').tap()
    const input = page.getByTestId('rename-dialog-input')
    await expect(input).toHaveValue(LONG_FILE)
    await expect(input).toBeFocused()
    expect(await selectionOf(input)).toEqual(STEM_SELECTION)
    return input
  }

  test('이름 변경 — 열자마자 치기 시작해도 뒤늦게 다시 거는 선택이 친 글자를 덮어쓰지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const input = await openRenameWithPausedClock(page)
    await page.keyboard.type('도')
    await page.clock.runFor(1000) // 멈췄던 타이머·프레임이 한꺼번에 돌아도
    await expect(page.getByTestId('drive-row-sheet')).toBeHidden() // 시트가 닫히며 포커스가 오간 뒤에도
    await page.keyboard.type('입제안서')
    await expect(input).toHaveValue('도입제안서.pdf')
  })

  test('이름 변경 — 열자마자 옮긴 커서도 뒤늦게 처음 선택으로 되돌아가지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const input = await openRenameWithPausedClock(page)
    await page.keyboard.press('End')
    await page.clock.runFor(1000)
    await expect(page.getByTestId('drive-row-sheet')).toBeHidden()
    await page.keyboard.type('x')
    await expect(input).toHaveValue(`${LONG_FILE}x`)
  })

  test('선택 모드에서 체크박스를 직접 탭해도 표시와 선택 수가 함께 바뀐다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await stubDrive(page)
    await page.goto(`/drive/spaces/${SPACE_ID}`)
    await longPress(page, page.getByTestId('drive-row-file-70'))
    const bar = page.getByTestId('bulk-toolbar')
    await expect(bar).toContainText('1개 선택')
    // 손을 뗄 때 오는 click 이 행 탭(미리보기 열기)으로 새지 않는다 — 선택만 되고 주소에 ?preview= 가 없다.
    await expect(page.getByTestId('select-file-70')).toBeChecked()
    expect(page.url()).not.toContain('preview=')

    // eslint-disable-next-line playwright/no-force-option -- 모바일 체크박스는 pointer-events-none 이라 그 좌표 탭(행이 받음)을 검증하려면 강제 탭이 필요하다
    await page.getByTestId('select-folder-10').tap({ force: true })
    await expect(page.getByTestId('select-folder-10')).toBeChecked()
    await expect(bar).toContainText('2개 선택')
    // eslint-disable-next-line playwright/no-force-option -- 모바일 체크박스는 pointer-events-none 이라 그 좌표 탭을 검증하려면 강제 탭이 필요하다
    await page.getByTestId('select-file-70').tap({ force: true })
    await expect(page.getByTestId('select-file-70')).not.toBeChecked()
    await expect(bar).toContainText('1개 선택')
  })

  test('선택 모드 머리 전체선택 체크박스는 행 체크박스와 같은 20px 이고 왼쪽 x 도 같은 줄이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubDrive(page)
    await page.goto(`/drive/spaces/${SPACE_ID}`)
    await longPress(page, page.getByTestId('drive-row-file-70'))
    const all = page.getByTestId('select-all')
    const rowCheck = page.getByTestId('select-file-70')
    await expect(all).toBeVisible()
    await expect(async () => {
      const a = await measureBox(all)
      const r = await measureBox(rowCheck)
      expect(a.width).toBe(20)
      expect(a.height).toBe(20)
      expect(r.width).toBe(20)
      expect(r.height).toBe(20)
      expect(Math.abs(a.x - r.x)).toBeLessThanOrEqual(1) // 왼쪽 끝 한 줄(WP-2846)
      // 머리 줄 글자와 세로 가운데가 같다(20px 줄 안에서 박스가 정확히 가운데)
      const label = await measureBox(page.getByText('전체선택', { exact: true }))
      expect(Math.abs((a.y + a.height / 2) - (label.y + label.height / 2))).toBeLessThanOrEqual(1)
    }).toPass()
  })

  // WP-2873: 머리 줄 높이는 20px 였다 — 글자까지 누를 수 있는 눌림 박스는 24px(WCAG 2.2 최소) 이상이어야 한다.
  test('선택 모드 머리 — 「전체선택」 줄 눌림 박스가 24px 이상이고 글자를 눌러도 전체가 선택된다', { tag: ['@layout', '@input'] }, async ({ authenticatedPage: page }) => {
    await stubDrive(page)
    await page.goto(`/drive/spaces/${SPACE_ID}`)
    await longPress(page, page.getByTestId('drive-row-file-70'))
    const label = page.locator('label:has([data-testid="select-all"])')
    await expect(label).toBeVisible()
    // 단발 측정은 레이아웃이 그려지는 찰나를 못 기다린다 — 저장소 관례대로 toPass 재시도로 잰다(WP-2737).
    await expect(async () => {
      const box = await measureBox(label, '전체선택 눌림 박스')
      expect(box.height).toBeGreaterThanOrEqual(24)
      // 리뷰 후속: label 이 목록 폭 전체를 차지하면 오른쪽 빈 곳도 눌림 영역이 된다 — 내용 폭으로 좁혀졌는지 본다.
      // 회귀 값(뷰포트 − 좌우 여백 32)과 내용 폭(~90px) 사이를 뷰포트에서 떨어뜨려 잡는다.
      expect(box.width).toBeLessThan(page.viewportSize()!.width - 100)
    }).toPass()
    // 글자만 눌러도 전체선택(체크박스+글자, aria-hidden span) — 터치 타깃 이슈니 실제 모바일 입력 경로(tap)로 확인하고
    // 체크박스 좌표는 피한다.
    await label.getByText('전체선택').tap()
    await expect(page.getByTestId('select-all')).toBeChecked()
    await expect(page.getByTestId('select-file-70')).toBeChecked()
    await expect(page.getByTestId('select-folder-10')).toBeChecked()
  })

  test('채널 파일 드로워에서도 ⋮ 시트와 선택 모드 하단 바가 화면 안에 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const CH_SPACE = 8800
    await stubChannelMessages(page)
    await page.route((u) => u.pathname === '/api/v1/messaging/channels/1/drive-space', (r) =>
      r.fulfill(json({ spaceId: CH_SPACE, archived: false })))
    await page.route((u) => u.pathname === `/api/v1/drive/spaces/${CH_SPACE}`, (r) =>
      r.fulfill(json(createSpace({ id: CH_SPACE, type: 'CHANNEL', name: '모바일-개편' }))))
    await page.route((u) => u.pathname === `/api/v1/drive/spaces/${CH_SPACE}/items`, (r) =>
      r.fulfill(json({ folders: [FOLDER], files: [FILE] })))
    await page.route(/\/api\/v1\/drive\/files\/\d+\/thumbnail/, (r) => r.fulfill({ status: 404 }))
    await page.goto('/chat/channels/1')
    await page.getByTestId('channel-files-button').tap()
    const drawer = page.getByTestId('drive-space-drawer')

    await drawer.getByTestId('drive-row-more-file-70').tap()
    await expect(page.getByTestId('drive-row-sheet')).toContainText(LONG_FILE)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('drive-row-sheet')).toBeHidden()

    await longPress(page, drawer.getByTestId('drive-row-file-70'))
    const bar = drawer.getByTestId('bulk-toolbar')
    await expect(bar).toContainText('1개 선택')
    const box = (await bar.boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  })
})

// WP-237: ≥1024 터치 태블릿 — 폭은 데스크톱이지만 hover 가 없어 ⋯ 하나가 같은 행 액션 목록을 드롭다운으로 연다.
// 드롭다운 항목·요청은 페이지 테스트가 지키고, 여기엔 실제 포커스 복귀와 터치 타깃 높이만 남긴다.
test.describe('드라이브 행 액션 — 터치 태블릿(≥1024px)', () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true })

  test('폴더 ⋯(44px) → 이름 변경 — 드롭다운이 닫히고 포커스가 돌아온 뒤에도 다이얼로그가 열려 입력에 초점이 있다', { tag: ['@input', '@layout'] }, async ({ authenticatedPage: page }) => {
    await stubDrive(page)
    await page.goto(`/drive/spaces/${SPACE_ID}`)
    const more = page.getByTestId('drive-row-more-folder-10')
    await expect(more).toBeVisible()
    expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44)

    await more.tap()
    await page.getByTestId('drive-row-action-rename').click()
    // 먼저 드롭다운이 완전히 닫히길 기다린다 — 닫히는 중의 창에서 통과하면 포커스 복귀 뒤의 상태를 못 본다.
    await expect(page.getByRole('menu')).toHaveCount(0)
    // 닫히고 포커스가 돌아온 뒤에도 이름 변경 다이얼로그가 열린 채 유지되고(포커스 복귀로 닫히지 않음) 입력에 초점이 있다.
    const input = page.getByTestId('folder-name-input')
    await expectStays(page, async () => (await input.isVisible()) && (await input.evaluate((el) => el === document.activeElement)), true, { ms: 200 })
  })
})

// WP-643·WP-1531: 모바일은 헤더 업로드 버튼이 ⋯ 메뉴 안이라, 업로드 중 진행·취소를 탭바 바로 위의 접힌 업로드 패널로 보인다.
test('모바일 단일 파일 업로드 — 탭바 위 접힌 패널에 진행 막대와 취소가 보이고, 선택 막대를 가리지 않으며, 취소하면 취소 안내로 바뀐다', { tag: ['@platform', '@layout'] }, async ({ authenticatedPage: page }) => {
  // 라우트 가로채기에선 실제 전송 진행 이벤트가 한 번에 끝나므로 업로드 XHR 에 42% 진행 이벤트를 직접 흘린다.
  await page.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.send = function (body) {
      if (body instanceof FormData) {
        const upload = this.upload
        setTimeout(() => upload.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded: 42, total: 100 })), 0)
      }
      return send.call(this, body)
    }
  })
  await stubDrive(page)
  let resolveUpload!: () => void
  const held = new Promise<void>((r) => (resolveUpload = r))
  await page.route((u) => u.pathname === `/api/v1/drive/spaces/${SPACE_ID}/files`, async (r) => {
    await held
    await r.fulfill(json(createFile({ id: 90, name: 'big.pdf' })))
  })
  await page.goto(`/drive/spaces/${SPACE_ID}`)
  await expect(page.getByTestId('drive-row-file-70')).toBeVisible()
  await page.getByTestId('file-input').setInputFiles({ name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(1024) })
  const panel = page.getByTestId('drive-upload-panel')
  await expect(panel).toBeVisible()
  // 모바일은 접힌 채 시작 — 한 줄에 「업로드 0/1」·전체 막대·「취소」
  await expect(page.getByTestId('drive-upload-panel-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(panel).toContainText('업로드 0/1')
  await expect(panel.getByTestId('drive-upload-panel-bar')).toHaveAttribute('aria-valuenow', '42')
  const cancel = panel.getByTestId('drive-upload-panel-cancel')
  await expect(cancel).toHaveText('취소')
  // 탭바가 있으면 그 바로 위, 없으면(공간 화면은 상세 화면이라 탭바가 없다) 화면 아래 8px 위. 좌우는 화면 안(양옆 8px).
  const viewport = page.viewportSize()!
  const tabbar = page.getByTestId('mobile-tabbar')
  await expect(async () => {
    const panelBox = await measureBox(panel)
    const floor = (await tabbar.isVisible()) ? (await measureBox(tabbar)).y : viewport.height
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(floor + 0.5)
    expect(floor - (panelBox.y + panelBox.height)).toBeLessThanOrEqual(12)
    expect(panelBox.x).toBeGreaterThanOrEqual(0)
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(viewport.width)
  }).toPass()
  // 선택 모드의 하단 일괄 작업 바가 뜨면 패널이 그 위로 비켜 바의 단추를 가리지 않는다.
  await longPress(page, page.getByTestId('drive-row-file-70'))
  const bar = page.getByTestId('bulk-toolbar')
  await expect(bar).toBeVisible()
  await expect(async () => {
    const [panelBox, barBox] = await Promise.all([measureBox(panel), measureBox(bar)])
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(barBox.y + 0.5)
  }).toPass()
  await page.getByTestId('bulk-clear').tap()
  await expect(bar).toHaveCount(0)
  await cancel.tap()
  await expect(panel).toContainText('업로드를 취소했습니다 · 0개 완료')
  await expect(cancel).toHaveCount(0)
  resolveUpload()
})

// WP-2859: 모바일 선택 모드에서만 키운 전체선택 체크박스(20px)가 데스크톱까지 새는 것을 막는다.
// useIsMobile 은 뷰포트 lg(1024px) 미만이므로 뷰포트만 1440 으로 바꾸면 데스크톱 판정이 된다.
test('데스크톱 폭에서는 전체선택 체크박스가 16px 그대로이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stubDrive(page)
  await page.goto(`/drive/spaces/${SPACE_ID}`)
  const all = page.getByTestId('select-all')
  await expect(all).toBeVisible()
  await expect(async () => {
    const a = await measureBox(all)
    expect(a.width).toBe(16)
    expect(a.height).toBe(16)
    // 리뷰 후속: 데스크톱에서도 머리 label 은 목록 폭을 차지하면 오른쪽 빈 곳이 눌림 영역이 된다(w-fit).
    const l = await measureBox(page.locator('label:has([data-testid="select-all"])'), '전체선택 눌림 박스')
    expect(l.width).toBeLessThan(page.viewportSize()!.width - 100)
  }).toPass()
})
