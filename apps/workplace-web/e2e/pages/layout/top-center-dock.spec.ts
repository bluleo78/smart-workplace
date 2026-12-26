// top-center-dock.spec.ts — 좁은 본문에서 상단 가운데 검색·「?」(·AI 칩)가 헤더 안으로 들어가는 마지막 밀도 단계(WP-1611)의 브라우저 판정.
// 도움말 패널을 연 채 1024~1280px 이슈 상세에서, 떠 있는 틀이 min() 항에 밀려 브레드크럼(이슈 키)을 덮던 회귀를 잡는다.
// jsdom 이 잴 수 없는 기하(실제 상자 교차)만 본다 — 단계 순서·이력은 headerDensity.test.ts 가 지킨다.
import type { Locator, Page } from '@playwright/test'

import { createChatThread } from '../../factories/chat.factory'
import { personalSpace } from '../../factories/drive.factory'
import { createIssue, createIssueDetail } from '../../factories/issue.factory'
import { createProject } from '../../factories/project.factory'
import { restoreAnimations } from '../../fixtures/animations'
import { mockApi } from '../../fixtures/api-mock'
import { disableAssistant, expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'
import { expectInside } from '../../fixtures/layout'
import { measureBox } from '../../fixtures/wait'

/** 이슈 상세(기본 WP-7)에 필요한 조회를 모두 막는다 — page-frame.spec 의 이슈 상세 목과 같은 구성. 프로젝트 이름은 길게 둬 경로가 자리를 다툰다. */
async function gotoIssue(page: Page, { number = 7 }: { number?: number } = {}) {
  // 부모 크럼(WP-3)까지 둬 경로가 프로젝트 › 부모 › 현재 세 단계로 자리를 다투게 한다.
  const base0 = createIssue({ id: 1, number, projectKey: 'WP', title: '헤더 겹침 확인' })
  const issue = { ...base0, parent: { number: 3, title: '상위 에픽', type: base0.type! } }
  const base = `/api/v1/projects/WP/issues/${number}`
  await mockApi(page, 'GET', '/api/v1/projects/WP', createProject({ key: 'WP', name: '스마트 워크플레이스' }))
  await mockApi(page, 'GET', base, createIssueDetail({ summary: issue }))
  for (const sub of ['watchers', 'labels', 'attachments', 'drive-links']) await mockApi(page, 'GET', `${base}/${sub}`, [])
  await mockApi(page, 'GET', `${base}/chat/thread`, createChatThread({ threadId: 999, recentMessages: [] }))
  for (const path of ['/api/v1/projects/WP/members', '/api/v1/projects/WP/labels', '/api/v1/drive/spaces']) await mockApi(page, 'GET', path, [])
  await mockApi(page, 'GET', '/api/v1/home/sessions', { items: [], nextCursor: null })
  await mockHelpBundle(page)
  await page.goto(`/projects/WP/issues/${number}`)
  await expect(page.getByTestId('breadcrumb-current')).toBeVisible()
  await expect(page.getByTestId('page-header').locator('[data-ai-actions]')).toBeVisible()
}

/**
 * 드라이브 개인 공간 루트(빈 목록) — 경로가 「내 드라이브」뿐이고 액션(🔗·새 폴더·업로드·휴지통)이 넓어, 패널을 열면 좌측 그룹이
 * useAiChipClamp 의 최소 폭(120px)보다 좁은 119px 로 줄어든다(WP-1612). 공간 조회(spaces/1)가 있어야 경로 이름과 🔗 가 실측과 같다.
 * 그러면 틀이 옮겨 가도 좌측 그룹 크기가 안 바뀌어, 틀 left 전환 종료에서 다시 재지 않으면 헤더 넣기에 못 들어간다.
 */
async function gotoDrive(page: Page, space = personalSpace({ id: 1 })) {
  await page.route((u) => u.pathname === '/api/v1/drive/quota', (r) => r.fulfill({ json: { usedBytes: 0, quotaBytes: 1024 ** 3 } }))
  await page.route((u) => u.pathname === '/api/v1/drive/spaces/1', (r) => r.fulfill({ json: space }))
  await page.route((u) => u.pathname === '/api/v1/drive/spaces', (r) =>
    r.request().method() === 'GET' ? r.fulfill({ json: [space] }) : r.fallback())
  await page.route((u) => /\/api\/v1\/drive\/spaces\/\d+\/items$/.test(u.pathname), (r) => r.fulfill({ json: { folders: [], files: [] } }))
  await mockHelpBundle(page)
  await page.goto('/drive')
  await expect(page.getByTestId('drive-page')).toBeVisible()
  await expect(page.getByTestId('page-header').locator('[data-ai-actions]')).toBeVisible()
}

interface Rect { left: number; right: number; top: number; bottom: number }

/**
 * 같은 프레임에서 보이는 상단 단추(칩·검색·「?」)와, 각 단추 자리에 실제로 그려진 헤더 좌측 그룹(← ·경로·이슈 키) 조각,
 * 액션·도움말 패널 상자를 잰다. 숨긴 틀(visibility:hidden)의 단추는 화면에 없으므로 「보이는」 것만 센다 — 같은 testid 가 둘 보이면 그것도 실패다.
 * 좌측 그룹은 상자 대신 단추 위 격자점의 elementsFromPoint 로 본다 — 그룹 밖으로 넘친 글자·구분자(이 이슈의 증상)는 상자로는 안 잡히고,
 * 잘린(clip) 부분은 점 판정에 걸리지 않아 「눈에 보이는 겹침」만 센다.
 */
async function measure(page: Page) {
  return page.evaluate(() => {
    const toRect = (el: Element): Rect => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    }
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    }
    const header = document.querySelector('[data-testid="page-header"]')!
    const leftGroup = header.querySelector('[data-ai-left-group]')
    const buttons: Record<string, { rect: Rect; under: string[] }[]> = {}
    for (const id of ['chat-launcher', 'global-search-toggle', 'help-toggle']) {
      buttons[id] = [...document.querySelectorAll(`[data-testid="${id}"]`)].filter(visible).map((el) => {
        const r = el.getBoundingClientRect()
        const under = new Set<string>()
        // 5×5 격자(가장자리 1px 안쪽) — 단추 아래·위 어디든 좌측 그룹 조각이 그려졌는지.
        for (let i = 0; i < 5; i++) {
          for (let j = 0; j < 5; j++) {
            const x = r.left + 1 + ((r.width - 2) * i) / 4
            const y = r.top + 1 + ((r.height - 2) * j) / 4
            for (const hit of document.elementsFromPoint(x, y)) {
              if (leftGroup && leftGroup.contains(hit)) under.add(hit.getAttribute('data-testid') ?? hit.tagName.toLowerCase())
            }
          }
        }
        return { rect: toRect(el), under: [...under] }
      })
    }
    const actions = header.querySelector('[data-ai-actions]')
    const panel = document.querySelector('[data-testid="help-panel"]')
    return {
      buttons,
      boxes: {
        '헤더 액션': actions ? toRect(actions) : null,
        '도움말 패널': panel && visible(panel) ? toRect(panel) : null,
      } as Record<string, Rect | null>,
    }
  })
}

/** 두 상자가 넓이를 가지고 겹치는지(맞닿음은 겹침이 아니다). */
function intersects(a: Rect, b: Rect) {
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5
}

/** 보이는 상단 단추가 testid 마다 하나씩이고, 어느 것도 경로·이슈 키·← ·액션·도움말 패널과 겹치지 않는다. */
async function expectNoCollision(page: Page, ai: boolean) {
  await expect(async () => {
    const { buttons, boxes } = await measure(page)
    expect(buttons['global-search-toggle'], '보이는 검색 단추 수').toHaveLength(1)
    expect(buttons['help-toggle'], '보이는 「?」 단추 수').toHaveLength(1)
    expect(buttons['chat-launcher'], '보이는 AI 칩 수').toHaveLength(ai ? 1 : 0)
    for (const [name, list] of Object.entries(buttons)) {
      for (const { rect, under } of list) {
        expect(under, `${name} 자리에 그려진 헤더 좌측 그룹(← ·경로·이슈 키) 조각`).toEqual([])
        for (const [obstacle, box] of Object.entries(boxes)) {
          if (box) expect(intersects(rect, box), `${name} 이(가) ${obstacle} 와 겹치지 않는다`).toBe(false)
        }
      }
    }
  }).toPass()
}

/** 상단 칩으로 AI 사이드 패널을 연다(top-center.spec·help-panel.spec 과 같은 방식). */
async function openAiPanel(page: Page) {
  await page.getByTestId('chat-launcher').click()
  await expect(page.getByTestId('ai-side-panel')).toBeVisible()
}

/**
 * 머리 줄 단추가 잘리지 않고 눌리는지(WP-3514) — 오른쪽 끝이 헤더 안이고, 32×32 이상이며,
 * 왼쪽 끝·가운데·오른쪽 끝(2px 안쪽)에 실제로 그려진 것이 그 단추다(잘리거나 덮인 부분은 점 판정에 걸리지 않는다).
 */
async function expectHeaderButtonFits(button: Locator, name: string) {
  await expect(async () => {
    await expectInside(button, button.page().getByTestId('page-header'), 0.5)
    const result = await button.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const y = r.top + r.height / 2
      return {
        width: r.width,
        height: r.height,
        hits: [r.left + 2, r.left + r.width / 2, r.right - 2].map((x) => el.contains(document.elementFromPoint(x, y))),
      }
    })
    expect(result.width, `${name} 폭`).toBeGreaterThanOrEqual(32)
    expect(result.height, `${name} 높이`).toBeGreaterThanOrEqual(32)
    expect(result.hits, `${name} 왼쪽·가운데·오른쪽 지점이 눌린다`).toEqual([true, true, true])
  }).toPass()
}

/** 넓은 폭에서는 가운데 떠 있는 틀로 보인다 — 숨김 표식이 없고, 단추가 헤더 밖, 앱 셸 안(레일과 본문 사이의 [data-ai-chip])에 있다. */
async function expectFloating(page: Page) {
  const frame = page.locator('[data-ai-chip]')
  await expect(frame).toBeVisible()
  await expect(frame).not.toHaveAttribute('data-ai-docked', /.*/)
  await expect(frame.getByTestId('global-search-toggle')).toBeVisible()
  await expect(page.getByTestId('page-header').getByTestId('global-search-toggle')).toHaveCount(0)
}

for (const ai of [true, false]) {
  test.describe(`상단 가운데 단추 헤더 넣기 — 비서 ${ai ? '있음' : '없음'}`, { tag: '@layout' }, () => {
    test.beforeEach(async ({ authenticatedPage: page }) => {
      if (!ai) await disableAssistant(page)
    })

    for (const width of [1024, 1100, 1280]) {
      test(`${width}px + 도움말 패널 — 검색·「?」가 이슈 키·경로·액션과 겹치지 않는다`, async ({ authenticatedPage: page }) => {
        await page.setViewportSize({ width, height: 900 })
        await gotoIssue(page)
        await openHelpPanel(page)
        await expectNoCollision(page, ai)
      })
    }

    // 이슈 상세는 경로가 길어 clamp 변화가 좌측 그룹 크기를 바꿔 다시 재게 됐지만, 짧은 경로는 그 신호가 없었다(WP-1612).
    // 고치기 전 코드에서 실패하는 것은 비서 없음 쪽이다 — 비서 있음은 넓은 칩이 첫 측정에서 단계를 바꿔 250ms 안정 재측정이 우연히 최종 자리를 잡는다(지킴용).
    test('1024px 드라이브 + 도움말 패널 — 짧은 경로도 검색·「?」가 덮지 않는다', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1024, height: 900 })
      await gotoDrive(page)
      // 공통 fixture 의 전환 끄기 style 을 걷어 실제 화면처럼 틀의 left 전환(200ms)을 돌린다 — 전환이 0s 면 헤더가 줄어드는 순간
      // 틀도 이미 새 자리에 있어 첫 측정이 맞게 나오고, 전환이 끝난 뒤 다시 재지 않던 결함이 드러나지 않는다.
      await restoreAnimations(page)
      await openHelpPanel(page)
      await expectNoCollision(page, ai)
      await expect(page.getByTestId('page-header').getByTestId('global-search-toggle')).toBeVisible()
    })

    // WP-3514: 패널을 열면 머리 줄이 좁아지고, 비서가 있으면 AI·검색·「?」까지 헤더에 들어와 오른쪽 끝 휴지통이 잘렸다.
    // AI 패널은 비서가 있어야 열 수 있다.
    for (const panel of ai ? (['도움말', 'AI', '도움말·AI'] as const) : (['도움말'] as const)) {
      test(`1024px 드라이브 + ${panel} 패널 — 머리 줄 단추가 잘리지 않고 눌린다`, async ({ authenticatedPage: page }) => {
        await page.setViewportSize({ width: 1024, height: 900 })
        await gotoDrive(page)
        if (panel !== 'AI') await openHelpPanel(page)
        if (panel !== '도움말') await openAiPanel(page)
        for (const id of ['copy-link-button', 'drive-new-folder', 'drive-upload', 'trash-toggle']) {
          await expectHeaderButtonFits(page.getByTestId(id), id)
        }
        await expectNoCollision(page, ai)
      })
    }

    test('1024px 드라이브 휴지통 + 도움말 패널 — 「← 드라이브」가 잘리지 않고 눌린다', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1024, height: 900 })
      await page.route((u) => u.pathname === '/api/v1/drive/spaces/1/trash', (r) => r.fulfill({ json: { items: [] } }))
      await gotoDrive(page)
      await openHelpPanel(page)
      await page.getByTestId('trash-toggle').click()
      await expect(page.getByTestId('trash-view')).toBeVisible()
      // 아이콘으로 줄어도 접근 이름은 글자 그대로다.
      const back = page.getByTestId('page-header').getByRole('button', { name: '← 드라이브' })
      await expectHeaderButtonFits(back, '← 드라이브')
      // 잘리지 않는 폭이어도 좁은 머리 줄에서는 다른 단추처럼 아이콘(32px)으로 줄어 있다.
      expect((await measureBox(back, '← 드라이브')).width, '← 드라이브 폭').toBeLessThanOrEqual(33)
      await expectNoCollision(page, ai)
    })

    test('1024px 드라이브 패널 닫힘 — 머리 줄은 글자 단추 그대로다', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1024, height: 900 })
      await gotoDrive(page)
      for (const [id, label] of [['drive-new-folder', '새 폴더'], ['drive-upload', '업로드'], ['trash-toggle', '휴지통']]) {
        const button = page.getByTestId(id)
        await expect(async () => {
          expect((await measureBox(button, id)).width, `${id} 폭`).toBeGreaterThanOrEqual(50)
          // 화면에서 숨긴(sr-only) 글자 칸은 폭 1px 다 — 보이는 글자인지 폭으로 가린다.
          expect((await measureBox(button.getByText(label, { exact: true }), `${label} 글자 칸`)).width, `${label} 글자 칸 폭`).toBeGreaterThan(20)
        }).toPass()
      }
    })

    // WP-3649: 패널을 열면 링크 복사·구독·삭제까지 선 머리 줄이 ← 와 이슈 키를 밀어냈다. 네 자리 번호·부모 있음이 가장 빡빡하다.
    for (const panel of ai ? (['도움말', 'AI', '도움말·AI'] as const) : (['도움말'] as const)) {
      test(`1024px 이슈 상세 + ${panel} 패널 — ← ·이슈 키·채팅·⋯ 가 잘리지 않고 눌린다(WP-3649)`, async ({ authenticatedPage: page }) => {
        await page.setViewportSize({ width: 1024, height: 800 })
        await gotoIssue(page, { number: 3649 })
        if (panel !== 'AI') await openHelpPanel(page)
        if (panel !== '도움말') await openAiPanel(page)
        for (const id of ['issue-back', 'issue-chat-open', 'issue-link-menu']) {
          await expectHeaderButtonFits(page.getByTestId(id), id)
        }
        const current = page.getByTestId('breadcrumb-current')
        await expect(current).toHaveText('WP-3649')
        await expect(async () => {
          const result = await current.evaluate((el) => {
            const r = el.getBoundingClientRect()
            return {
              overflow: el.scrollWidth - el.clientWidth,
              hit: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
            }
          })
          expect(result.overflow, '이슈 키가 말줄임되지 않는다').toBeLessThanOrEqual(0)
          expect(result.hit, '이슈 키 가운데가 덮이지 않는다').toBe(true)
        }).toPass()
        await expectNoCollision(page, ai)
      })
    }

    test('1024px 이슈 상세 패널 닫힘 — 구독·삭제는 글자 단추 그대로다(WP-3649)', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1024, height: 800 })
      await gotoIssue(page, { number: 3649 })
      for (const [id, label] of [['watch-toggle', '구독'], ['issue-delete', '삭제']]) {
        await expect(page.getByTestId(id)).toContainText(label)
        await expect.poll(async () => (await measureBox(page.getByTestId(id), id)).width, `${id} 폭`).toBeGreaterThanOrEqual(50)
      }
    })

    test('1440px 패널 닫힘 — 가운데 떠 있는 틀로 보인다', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await gotoIssue(page)
      await expectFloating(page)
      await expectNoCollision(page, ai)
    })
  })
}

// 포커스·상태 유지·왕복은 비서(AI 칩) 유무와 무관한 틀 이동 로직이라 비서 있음 한 번만 본다 — 비서 없음 변형은 위 폭 테스트가 단추 수·겹침으로 지킨다(WP-2433).
test.describe('상단 가운데 단추 헤더 넣기 — 왕복·포커스·검색 상태', { tag: '@input' }, () => {
  // 헤더 넣기 ↔ 가운데 복귀 때 단추가 다시 마운트되면 포커스가 body 로 떨어졌다(WP-1505 포커스 복귀 회귀, WP-1611 리뷰).
  test('도움말 패널을 「?」·✕ 두 방법으로 닫아 헤더에서 가운데로 돌아오고, ✕ 로 닫은 뒤 포커스가 「?」에 남는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1024, height: 900 })
    await gotoIssue(page)
    await openHelpPanel(page)
    await expectNoCollision(page, true)
    // 자리가 모자라면 떠 있는 틀 대신 헤더 안(오른쪽 액션 앞)에 같은 단추가 선다.
    await expect(page.getByTestId('page-header').getByTestId('global-search-toggle')).toBeVisible()
    // 헤더 안의 「?」(또는 떠 있는 「?」) 어느 쪽이든 같은 도움말 상태를 여닫는다.
    await page.getByTestId('help-toggle').click()
    await expect(page.getByTestId('help-panel')).toBeHidden()
    await expectFloating(page)

    // 다시 열어 이번엔 ✕ 로 닫는다 — 패널이 「?」로 돌려준 포커스가 헤더 → 가운데 이동 뒤에도 같은 단추에 있다.
    await openHelpPanel(page)
    await expect(page.getByTestId('page-header').getByTestId('help-toggle')).toBeVisible()
    await page.getByTestId('help-close').click()
    await expect(page.getByTestId('help-panel')).toBeHidden()
    await expectFloating(page)
    await expect(page.getByTestId('help-toggle')).toBeFocused()
  })

  test('키보드로 「?」를 눌러 헤더로 들어가도 포커스가 「?」에 남는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1024, height: 900 })
    await gotoIssue(page)
    await expectFloating(page)
    await page.getByTestId('help-toggle').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('help-panel')).toBeVisible()
    await expect(page.getByTestId('page-header').getByTestId('help-toggle')).toBeVisible()
    await expect(page.getByTestId('help-toggle')).toBeFocused()
  })

  // 트리거가 다시 마운트되면 팔레트가 닫히고(useSearchPaletteSession 정리) 입력한 검색어도 사라졌다(WP-1611 리뷰).
  test('검색 팔레트가 열린 채 헤더 넣기가 바뀌어도 팔레트와 검색어가 남는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1600, height: 900 })
    await gotoIssue(page)
    await openHelpPanel(page)
    await expectFloating(page)
    await page.getByTestId('global-search-toggle').click()
    const input = page.getByTestId('global-search-input')
    await expect(input).toBeVisible()
    await input.fill('헤더')
    // 좁히면 헤더로 들어간다 — 팔레트는 그대로 열려 있고 검색어도 남는다.
    await page.setViewportSize({ width: 1024, height: 900 })
    await expect(page.getByTestId('page-header').getByTestId('global-search-toggle')).toBeAttached()
    await expect(page.getByTestId('global-search')).toBeVisible()
    await expect(input).toHaveValue('헤더')
    // 다시 넓히면 가운데로 돌아온다 — 마찬가지로 남는다.
    await page.setViewportSize({ width: 1600, height: 900 })
    await expect(page.locator('[data-ai-chip]').getByTestId('global-search-toggle')).toBeAttached()
    await expect(page.getByTestId('global-search')).toBeVisible()
    await expect(input).toHaveValue('헤더')
  })
})

// WP-3649: 좁은 머리 줄에서는 삭제가 ⋯ 안에 있다 — 메뉴 → 확인 창 → 취소 뒤 초점이 갈 곳은 실제 브라우저에서만 드러난다.
test.describe('이슈 상세 좁은 머리 줄 — ⋯ 에서 삭제', { tag: '@input' }, () => {
  test('⋯ → 삭제로 확인 창이 뜨고 취소하면 초점이 ⋯ 로 돌아온다(WP-3649)', async ({ authenticatedPage: page }) => {
    await disableAssistant(page)
    await page.setViewportSize({ width: 1024, height: 800 })
    await gotoIssue(page)
    await openHelpPanel(page)
    const trigger = page.getByTestId('issue-link-menu')
    await expect(page.getByTestId('issue-delete')).toHaveCount(0)
    await trigger.click()
    await page.getByTestId('menu-delete').click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '취소' }).click()
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
  })

  test('채팅을 연 채 본문이 좁아져 아이콘 단추로 바뀌어도 닫으면 초점이 채팅 단추로 돌아온다(WP-3649)', async ({ authenticatedPage: page }) => {
    await disableAssistant(page)
    await page.setViewportSize({ width: 1440, height: 800 })
    await gotoIssue(page)
    await openHelpPanel(page)
    const chat = page.getByTestId('issue-chat-open')
    await expect(chat).toContainText('채팅')
    await chat.click()
    const drawer = page.getByTestId('issue-chat-drawer')
    await expect(drawer).toBeVisible()
    await page.setViewportSize({ width: 1300, height: 800 })
    await expect(chat).not.toContainText('채팅')
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect(chat).toBeFocused()
  })
})

// WP-2925: 틀이 body 포털이면 DOM 순서상 본문 뒤라 Tab 이 시각 순서(레일 → 상단 칩·검색·「?」 → 본문)를 따르지 않았다.
test.describe('상단 가운데 틀 Tab 순서', { tag: '@input' }, () => {
  test('1440px — 「?」 다음 Tab 은 본문으로, 레일 마지막 요소 다음 Tab 은 상단 틀로 간다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await gotoIssue(page)
    await expectFloating(page)
    // (a) 「?」 → Tab → 본문(#main-content) 안
    await page.getByTestId('help-toggle').focus()
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => !!document.activeElement?.closest('#main-content'))).toBe(true)
    // (b) 레일의 마지막 포커스 요소 → Tab → 상단 틀 안(틀이 레일과 본문 사이에 있어야 맞는다. 포털이면 본문 쪽으로 간다)
    await page.getByTestId('rail-user-menu').focus()
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-ai-chip]'))).toBe(true)
    // 틀이 앱 셸(페이지 영역) 안에 있다
    await expect(page.locator('[data-ai-page-root] > [data-ai-chip]')).toHaveCount(1)
  })
})

// WP-3514 리뷰 후속: 접힌 단추는 아이콘뿐이라 이름을 툴팁으로 알린다. 비활성 단추의 마우스 통과와 실제 폭(컨테이너 쿼리)은 브라우저에서만 드러난다.
test.describe('드라이브 머리 줄 — 접힌 단추의 이름 툴팁', { tag: '@input' }, () => {
  test('좁은 머리 줄에서는 키보드 초점과 마우스에 이름이 뜨고, 넓으면 뜨지 않는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1024, height: 900 })
    await gotoDrive(page)
    const tooltip = page.getByRole('tooltip')

    // 넓을 때 — 옆의 링크 복사 툴팁이 떴다가 닫히는 것으로 초점이 옮겨진 뒤임을 확인한다.
    await page.getByTestId('copy-link-button').focus()
    await page.keyboard.press('Tab')
    await expect(page.getByTestId('drive-new-folder')).toBeFocused()
    await expect(tooltip).toHaveCount(0)
    await page.getByTestId('drive-upload').hover()
    // eslint-disable-next-line playwright/no-wait-for-timeout -- 뜨지 않음을 보려면 툴팁 지연(300ms)이 지나야 한다. 기다릴 다른 신호가 없다.
    await page.waitForTimeout(500)
    await expect(tooltip).toHaveCount(0)

    await openHelpPanel(page)
    await expect.poll(async () => (await measureBox(page.getByTestId('trash-toggle'), '휴지통')).width).toBeLessThanOrEqual(33)
    await page.getByTestId('copy-link-button').focus()
    // 배열형 단언 — 닫힘 애니메이션 동안 앞 툴팁이 남는데, 단수형은 strict 위반이면 재시도 없이 실패한다.
    for (const [id, name] of [['drive-new-folder', '새 폴더'], ['drive-upload', '업로드'], ['trash-toggle', '휴지통']]) {
      await page.keyboard.press('Tab')
      await expect(page.getByTestId(id)).toBeFocused()
      await expect(tooltip).toHaveText([name])
    }

    await page.getByTestId('drive-upload').hover()
    await expect(tooltip).toHaveText(['업로드'])
  })

  test('보관된 공간의 접힌 비활성 단추에도 마우스를 올리면 이름이 뜬다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1024, height: 900 })
    await gotoDrive(page, personalSpace({ id: 1, archived: true }))
    await openHelpPanel(page)
    const upload = page.getByTestId('drive-upload')
    await expect(upload).toBeDisabled()
    await expect.poll(async () => (await measureBox(upload, '업로드')).width).toBeLessThanOrEqual(33)
    // 비활성 단추 위의 한 점으로 마우스를 옮긴다 — 단추를 통과해 바깥 칸이 받는지가 요점이라 locator.hover 의 검사를 거치지 않는다.
    const box = await measureBox(upload, '업로드')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.getByRole('tooltip')).toHaveText('업로드')
  })
})
