// 좁은 노트 「최근」·「즐겨찾기」 목록(WP-3654) E2E — 1024px 에서 도움말·AI 패널을 열어도 페이지 제목이 읽히는지 실제 폭으로 지킨다.
// 고정 폭 칸이 남아 제목 칸이 0px 이 되던 결함이라, 컨테이너 쿼리·폭·넘침은 jsdom 이 잴 수 없다.
import type { Page } from '@playwright/test'

import type { WikiRecentPage, WikiStarredPage } from '../../../src/types/wiki'
import { wikiPageSummary, wikiSpace } from '../../factories/wiki.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'
import { stableBox } from '../../fixtures/wait'

const PAGE_ID = 101
/** 긴 제목·긴 공간 이름·상위 경로 — 가로 넘침이 가장 나기 쉬운 행. */
const row = {
  pageId: PAGE_ID,
  title: '2026년 하반기 제품 로드맵 검토 회의록 및 분기별 실행 계획과 담당자별 후속 조치 정리 최종본',
  spaceId: 1,
  spaceName: '디지털전환추진본부 클라우드플랫폼사업부 인프라운영팀',
  ancestorTitles: ['2026년 사업계획 및 예산 편성 자료 모음', '경영진 보고용 최종본 보관 폴더'],
  url: 'http://localhost/wiki/spaces/1/pages/101',
}
const at = new Date(Date.now() - 600_000).toISOString()
const recent: WikiRecentPage = { items: [{ ...row, lastAction: 'EDIT', lastAt: at }], nextCursor: null }
const starred: WikiStarredPage = { items: [{ ...row, starredAt: at }], nextCursor: null }

/** 두 화면 — 주소, testid 앞머리, 때 칸·접힌 때 줄의 testid 조각. */
const VIEWS = [
  { name: '최근', path: '/wiki/recent', id: 'wiki-recent', when: 'activity' },
  { name: '즐겨찾기', path: '/wiki/starred', id: 'wiki-starred', when: 'when' },
]
type View = (typeof VIEWS)[number]

/**
 * 노트 API 를 모킹하고 1024×800 창에서 목록 화면을 연다. 패널 닫은 폭(약 744px)이 경계(704px) 위인 것은 접힌 앱 레일과
 * 기본 사이드바 폭을 전제하므로, 그 기억 값을 지워 기본 상태를 못박는다. storage 는 앱이 뜨기 전에 심는 패널 폭.
 */
async function open(page: Page, view: View, storage: Record<string, string> = {}) {
  await mockApi(page, 'GET', '/api/v1/wiki/spaces', [wikiSpace({ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })])
  await mockApi(page, 'GET', '/api/v1/wiki/spaces/1/pages', [wikiPageSummary({ id: 5, title: '노트 하나' })])
  await mockApi(page, 'GET', '/api/v1/wiki/recent', recent)
  await mockApi(page, 'GET', '/api/v1/wiki/starred', starred)
  await mockApi(page, 'GET', '/api/v1/wiki/starred/ids', { pageIds: [PAGE_ID] })
  await mockHelpBundle(page)
  await page.addInitScript((entries) => {
    window.localStorage.removeItem('app-rail-expanded')
    window.localStorage.removeItem('sidebar-width:wiki')
    for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value)
  }, storage)
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto(view.path)
  await expect(page.getByTestId(`${view.id}-row-${PAGE_ID}`)).toBeVisible()
}

/** 목록과 그 안의 머리 줄·제목·때 칸·접힌 때 줄·⋯ 단추. */
function parts(page: Page, view: View) {
  const list = page.getByTestId(`${view.id}-list`)
  const item = page.getByTestId(`${view.id}-row-${PAGE_ID}`)
  return {
    list,
    item,
    header: list.getByRole('columnheader', { name: '제목', exact: true }),
    title: item.getByRole('link', { name: row.title }),
    column: page.getByTestId(`${view.id}-${view.when}-${PAGE_ID}`),
    folded: page.getByTestId(`${view.id}-${view.when}-mobile-${PAGE_ID}`),
    menu: page.getByTestId(`${view.id}-menu-${PAGE_ID}`),
  }
}

/** 여는 패널과, 다 연 뒤 오른쪽 칸의 [testid, 기대 폭(px)], 남아야 하는 제목 링크 폭(px). */
const CASES: { title: string; help?: boolean; ai?: boolean; dock: [testId: string, width: number]; minTitle: number; storage?: Record<string, string> }[] = [
  { title: '도움말', help: true, dock: ['help-panel', 360], minTitle: 150 },
  { title: 'AI', ai: true, dock: ['ai-side-panel', 380], minTitle: 150 },
  // 1024px 에서는 둘을 위아래로 합친 한 칸(AI 패널 폭)이 된다.
  { title: '도움말과 AI', help: true, ai: true, dock: ['right-dock-stacked', 380], minTitle: 150 },
  // 목록이 약 221px 까지 줄어드는 가장 좁은 경우.
  { title: '600px 도움말', help: true, dock: ['help-panel', 600], minTitle: 40, storage: { 'help-panel-width': '600' } },
]

test.describe('좁은 노트 목록', { tag: '@layout' }, () => {
  for (const view of VIEWS) {
    for (const { title, help, ai, dock, minTitle, storage } of CASES) {
      test(`「${view.name}」 ${title} 패널을 열어도 제목이 읽힌다`, async ({ authenticatedPage: page }) => {
        await open(page, view, storage)
        if (help) await openHelpPanel(page)
        if (ai) {
          await page.getByTestId('chat-launcher').click()
          await expect(page.getByTestId('ai-side-panel')).toBeVisible()
        }
        // 기억 값이 무시되면 600px 경우가 기본 폭 경우와 같은 것을 재게 되므로 패널 폭부터 확인한다.
        const [testId, width] = dock
        await expect
          .poll(async () => Math.round((await page.getByTestId(testId).boundingBox())?.width ?? 0), { message: `${testId} 폭` })
          .toBe(width)

        const p = parts(page, view)
        const titleBox = await stableBox(p.title, '제목 링크')
        expect(titleBox.width, '제목 폭').toBeGreaterThanOrEqual(minTitle)

        // 목록과 그 바깥 스크롤 영역 모두 가로로 넘치지 않는다.
        const overflow = await p.list.evaluate((el) => {
          let scroller = el.parentElement
          while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
          return { list: el.scrollWidth - el.clientWidth, scroller: scroller ? scroller.scrollWidth - scroller.clientWidth : null }
        })
        expect(overflow.list, '목록 가로 넘침').toBeLessThanOrEqual(0)
        expect(overflow.scroller, '스크롤 영역을 찾음').not.toBeNull()
        expect(overflow.scroller, '스크롤 영역 가로 넘침').toBeLessThanOrEqual(0)

        await expect(p.header).toBeHidden()
        await expect(p.column).toBeHidden()
        await expect(p.folded).toBeVisible()

        // 별·⋯ 단추가 목록 안에 남는다.
        const listBox = await stableBox(p.list, '목록')
        const buttons = p.item.getByRole('button')
        await expect(p.menu).toBeVisible()
        await expect(buttons).toHaveCount(2)
        for (const button of await buttons.all()) {
          await expect(button).toBeVisible()
          const box = await stableBox(button, '행 단추')
          expect(box.x + box.width, '행 단추 오른쪽 끝').toBeLessThanOrEqual(listBox.x + listBox.width)
        }
      })
    }

    test(`「${view.name}」 패널을 닫은 1024px 에서는 표가 그대로다`, async ({ authenticatedPage: page }) => {
      await open(page, view)

      const p = parts(page, view)
      // 경계 44rem(704px) 이상이라는 전제를 먼저 확인한다 — 레일·사이드바 기본값이 바뀌면 여기서 드러난다.
      expect((await stableBox(p.list, '목록')).width, '목록 폭').toBeGreaterThanOrEqual(704)
      await expect(p.header).toBeVisible()
      await expect(p.column).toBeVisible()
      await expect(p.folded).toBeHidden()
    })
  }
})
