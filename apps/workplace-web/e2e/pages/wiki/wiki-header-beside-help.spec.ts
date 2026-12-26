// 도움말 패널을 연 좁은 창의 노트·HTML 문서 머리 줄(WP-3644) — 단계 훅이 실제 폭에서 동작해 단추가 잘리거나 덮이지 않고 제목이 남는지(@layout),
// ⋯ 「목차」의 펼침 목록이 메뉴의 초점 복귀에 닫히지 않는지(@input).
// 단계별로 무엇이 메뉴에 들어가는지·항목의 막힘과 까닭은 WikiPageHeader.test.tsx·WikiHtmlDocumentView.test.tsx 가 지킨다.
import type { Page } from '@playwright/test'

import { wikiHtmlLock, wikiHtmlPageDetail, wikiPageDetail, wikiPageSummary, wikiSpace } from '../../factories/wiki.factory'
import { disableAssistant, expect, test } from '../../fixtures/auth.fixture'
import { connectCollabPeer, leaveAllCollabPeers, seedCollabDoc } from '../../fixtures/collab'
import { mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'
import { LAYOUT_PEERS } from '../../fixtures/presence'
import { measureBox } from '../../fixtures/wait'
import { mockHtmlScriptsCheck } from '../../fixtures/wiki-mock'

/** 잘리기 쉽도록 긴 제목 — 짧으면 제목 폭 40px 판정이 머리 줄 넘침과 무관하게 흔들린다. */
const TITLE = '분기 실적 검토와 다음 분기 실행 계획'

/** 노트(NATIVE) 또는 HTML 문서 한 쪽을 연다. HTML 은 편집 시작(잠금)까지 흉내 낸다. locked 면 수정 잠금이 켜진 노트, aiWritten 이면 AI 생성 표식이 붙는 노트, shared 면 링크로 공유 중이다. */
async function gotoPage(page: Page, kind: 'note' | 'html', { locked = false, aiWritten = false, shared = false }: { locked?: boolean; aiWritten?: boolean; shared?: boolean } = {}) {
  const detail =
    kind === 'html'
      ? wikiHtmlPageDetail({ id: 9, title: TITLE, shared, html: '<!doctype html><html><body><h1>매출 차트</h1></body></html>' })
      : wikiPageDetail({
          id: 9,
          title: TITLE,
          shared,
          ...(aiWritten ? { aiLastUsedAt: '2026-12-20T03:00:00Z' } : {}),
          ...(locked ? { editLockedBy: 1, editLockedAt: '2026-12-20T03:00:00Z', editLockedByName: '테스트 사용자' } : {}),
        })
  const lock = wikiHtmlLock({ locked: true, mine: true, holderId: 1, holderName: '테스트 사용자' })
  await page.route('**/api/v1/wiki/spaces', (r) => r.fulfill({ json: [wikiSpace({ id: 1, name: '팀 노트', role: 'OWNER' })] }))
  await page.route('**/api/v1/wiki/spaces/1/pages', (r) =>
    r.fulfill({ json: [wikiPageSummary({ id: 9, title: TITLE, kind: detail.kind })] }))
  await page.route((u) => u.pathname === '/api/v1/wiki/pages/9', (r) => r.fulfill({ json: detail }))
  for (const sub of ['backlinks', 'mentions']) await page.route(`**/api/v1/wiki/pages/9/${sub}`, (r) => r.fulfill({ json: [] }))
  await page.route((u) => u.pathname === '/api/v1/wiki/pages/9/html-lock', (r) => {
    const method = r.request().method()
    if (method === 'POST') return r.fulfill({ json: { token: 'tok-1', lock, draft: null } })
    if (method === 'DELETE') return r.fulfill({ status: 204, body: '' })
    return r.fulfill({ json: method === 'PUT' ? lock : wikiHtmlLock() })
  })
  await mockHtmlScriptsCheck(page)
  await mockHelpBundle(page)
  await page.goto('/wiki/spaces/1/pages/9')
  await expect(page.getByTestId('wiki-breadcrumb-current')).toBeVisible()
  await expect(page.getByTestId(kind === 'html' ? 'wiki-html-frame' : 'wiki-page-menu')).toBeVisible()
}

/**
 * 머리 줄을 쓸 수 있는지 — 보이는 단추마다 가운데 점에 실제로 그려진 것이 그 단추이고(덮이거나 잘리면 점 판정에 걸리지 않는다)
 * 오른쪽 끝이 머리 줄 안이며, 현재 페이지 제목이 40px 이상 남는다. 패널을 여는 전환 중일 수 있어 재시도한다.
 */
async function expectHeaderUsable(page: Page) {
  const header = page.getByTestId('wiki-page-header')
  // 패널이 열린 뒤에도 상단 동그라미가 머리 줄로 옮겨 들어오며 제목을 한 번 더 좁힌다 — 그 전의 넉넉한 순간을 재고 통과하지 않게
  // 머리 줄 안 요소의 자리가 잇단 두 번의 측정에서 같을 때까지 기다린다.
  let previous = ''
  await expect
    .poll(
      async () => {
        const now = await header.evaluate((root) =>
          [root, ...root.querySelectorAll('[data-testid]')]
            .map((el) => el.getBoundingClientRect())
            .map((r) => `${Math.round(r.left)}:${Math.round(r.width)}`)
            .join(' '))
        const settled = now === previous
        previous = now
        return settled
      },
      { message: '머리 줄 배치가 멈춤', intervals: [500] },
    )
    .toBe(true)
  await expect(async () => {
    const result = await header.evaluate((root) => {
      const right = root.getBoundingClientRect().right
      const buttons = [...root.querySelectorAll('button')].filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 1 && r.height > 1 && el.checkVisibility({ checkVisibilityCSS: true })
      })
      return {
        count: buttons.length,
        broken: buttons.flatMap((el) => {
          const r = el.getBoundingClientRect()
          const hit = el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
          const inside = r.right <= right + 0.5
          return hit && inside ? [] : [{ button: el.dataset.testid ?? el.ariaLabel ?? el.textContent, hit, over: r.right - right }]
        }),
      }
    })
    expect(result.count, '머리 줄의 보이는 단추 수').toBeGreaterThan(0)
    expect(result.broken, '눌리지 않거나 머리 줄 밖으로 넘친 단추').toEqual([])
    expect((await measureBox(header.getByTestId('wiki-breadcrumb-current'), '현재 제목')).width, '제목 폭').toBeGreaterThanOrEqual(40)
  }).toPass()
}

/** HTML 문서 편집을 시작한다 — 좁은 머리 줄에서는 보기 방식이 ⋯ 안에 있다. */
async function startHtmlEdit(page: Page) {
  await page.getByTestId('wiki-html-menu').click()
  await page.getByTestId('wiki-html-mode-edit').click()
  await expect(page.getByTestId('wiki-html-source-save')).toBeVisible()
}

/** 비서 있는 계정의 조건 — AI 동그라미가 실제로 보여야 가장 빡빡한 배치를 잰 것이다. */
async function expectAiCircle(page: Page) {
  await expect(page.getByTestId('chat-launcher').filter({ visible: true })).toHaveCount(1)
}

// 비서가 있으면 AI 동그라미가 머리 줄에 더 들어와 가장 빡빡하다.
for (const ai of [true, false]) {
  test.describe(`좁은 노트·HTML 문서 머리 줄 — 비서 ${ai ? '있음' : '없음'} (WP-3644)`, { tag: '@layout' }, () => {
    test.beforeEach(async ({ authenticatedPage: page }) => {
      if (!ai) await disableAssistant(page)
    })

    test('1024px + 도움말 노트 — 단추가 모두 눌리고 제목이 보이며, 닫으면 AI 단추가 돌아온다', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1024, height: 800 })
      await gotoPage(page, 'note')
      await openHelpPanel(page)
      const aiButton = page.getByTestId('wiki-page-header').getByTestId('wiki-ai-header-button')
      await expect(aiButton).toHaveCount(0)
      if (ai) await expectAiCircle(page)
      await expectHeaderUsable(page)

      await page.getByTestId('help-close').click()
      await expect(aiButton).toBeVisible()
    })

    test('1024px + 도움말 HTML 보기 — ⋯ 에서 공유·버전 기록이 열리고, 닫으면 버전 기록 단추가 돌아온다', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1024, height: 800 })
      await gotoPage(page, 'html')
      await openHelpPanel(page)
      const menu = page.getByTestId('wiki-html-menu')
      const history = page.getByTestId('wiki-page-header').getByTestId('wiki-html-history')
      await expect(menu).toBeVisible()
      if (ai) await expectAiCircle(page)
      await expectHeaderUsable(page)

      await menu.click()
      await page.getByTestId('wiki-share-button').click()
      await expect(page.getByTestId('wiki-share-dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('wiki-share-dialog')).toBeHidden()

      await menu.click()
      await page.getByTestId('wiki-html-history').click()
      await expect(page.getByTestId('wiki-html-revision-dialog')).toBeVisible()
      // 목록 조회는 모킹하지 않았다(열리는지만 본다). 이 창은 여는 곳과 무관하게 초점이 미리보기 iframe 에 가 Escape 가 닿지 않으므로(기존 동작) 「닫기」로 닫는다.
      await page.getByTestId('wiki-html-revision-dialog').getByRole('button', { name: '닫기' }).first().click()
      await expect(page.getByTestId('wiki-html-revision-dialog')).toBeHidden()

      await page.getByTestId('help-close').click()
      await expect(history).toBeVisible()
    })

    test('1024px + 도움말 HTML 편집 중 — 취소·저장·⋯ 가 눌린다', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1024, height: 800 })
      // 공유 중 표식까지 있어 단추가 가장 많은 상태다.
      await gotoPage(page, 'html', { shared: true })
      await openHelpPanel(page)
      await startHtmlEdit(page)
      await expect(page.getByTestId('wiki-page-shared-badge')).toBeVisible()
      for (const id of ['wiki-html-source-cancel', 'wiki-html-source-save', 'wiki-html-menu']) {
        await expect(page.getByTestId(id)).toBeVisible()
      }
      if (ai) await expectAiCircle(page)
      await expectHeaderUsable(page)
    })

    for (const kind of ['note', 'html'] as const) {
      test(`1280px + 도움말 ${kind === 'note' ? '노트' : 'HTML 보기'} — 단추가 모두 눌리고 제목이 보인다`, async ({ authenticatedPage: page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await gotoPage(page, kind)
        await openHelpPanel(page)
        // 도움말이 머리 줄을 좁힌 뒤를 본다 — 노트는 공유가 아이콘으로, HTML 은 ⋯ 가 생긴다.
        if (kind === 'html') await expect(page.getByTestId('wiki-html-menu')).toBeVisible()
        else await expect.poll(async () => (await measureBox(page.getByTestId('wiki-share-button'), '공유')).width).toBeLessThanOrEqual(36.5)
        if (ai) await expectAiCircle(page)
        await expectHeaderUsable(page)
      })
    }
  })
}

// 함께 보는 사람·수정 잠금은 머리 줄에 칩을 더한다 — 비서 있음(기본)에서 제목이 0px 까지 밀리던 조합이다.
test.describe('함께 보는 사람·잠금이 있는 좁은 노트 머리 줄 (WP-3644)', { tag: '@layout' }, () => {
  test.afterEach(() => leaveAllCollabPeers())

  for (const { width, headerWidth, people, locked, aiWritten = false, shared = false } of [
    { width: 1024, headerWidth: 384, people: 4, locked: false },
    { width: 1280, headerWidth: 640, people: 4, locked: false },
    { width: 1024, headerWidth: 384, people: 0, locked: true },
    { width: 1024, headerWidth: 384, people: 4, locked: true },
    { width: 1024, headerWidth: 384, people: 4, locked: true, aiWritten: true },
    { width: 1024, headerWidth: 384, people: 4, locked: true, shared: true },
  ]) {
    const state = [people && `함께 보는 사람 ${people}명`, locked && '잠김', aiWritten && 'AI 생성 표식', shared && '공유 중'].filter(Boolean).join(' + ')
    test(`${width}px + 도움말 노트, ${state} — 단추가 모두 눌리고 제목이 보인다`, async ({ authenticatedPage: page, collabNs }) => {
      await page.setViewportSize({ width, height: 800 })
      await seedCollabDoc(collabNs, 9, '회의 내용', 'OWNER')
      await gotoPage(page, 'note', { locked, aiWritten, shared })
      for (const user of LAYOUT_PEERS.slice(0, people)) await connectCollabPeer(collabNs, 9, user)
      await openHelpPanel(page)
      await expectAiCircle(page)
      const header = page.getByTestId('wiki-page-header')
      // 재려는 상태가 실제로 머리 줄에 있는지 먼저 본다 — 접속자·잠김 칩이 없으면 넉넉한 배치를 재고 통과한다.
      if (people) await expect(header.getByRole('button', { name: `이 노트를 보고 있는 사람 ${people}명 — 목록 보기` })).toBeVisible()
      await expect(header.getByTestId('wiki-page-edit-lock-badge')).toHaveCount(locked ? 1 : 0)
      await expect(header.getByTestId('wiki-page-ai-attribution-badge')).toHaveCount(aiWritten ? 1 : 0)
      await expect(header.getByTestId('wiki-page-shared-badge')).toHaveCount(shared ? 1 : 0)
      // 패널이 다 열리기 전의 넓은 머리 줄을 재고 통과하지 않게, 좁아진 폭(설계 문서의 실측값)이 된 뒤에 잰다.
      await expect.poll(async () => (await measureBox(header, '머리 줄')).width).toBeLessThanOrEqual(headerWidth)
      await expectHeaderUsable(page)
      if (people) await expect(header.getByTestId('wiki-presence-count')).toHaveText(String(people))
    })
  }
})

test('1024px + 도움말 노트 — ⋯ 「목차」의 목록이 열린 채 남고, Escape 로 닫으면 초점이 ⋯ 에 있다', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await gotoPage(page, 'note')
  await openHelpPanel(page)
  const menu = page.getByTestId('wiki-page-menu')
  await menu.click()
  await page.getByTestId('wiki-menu-toc').click()
  const popover = page.getByTestId('wiki-toc-popover')
  await expect(popover).toBeVisible()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- 메뉴의 초점 복귀에 곧바로 닫히지 않음(부재)을 보려면 시간이 지나야 한다. 기다릴 신호가 없다.
  await page.waitForTimeout(300)
  await expect(popover).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(popover).toBeHidden()
  await expect(menu).toBeFocused()
})
