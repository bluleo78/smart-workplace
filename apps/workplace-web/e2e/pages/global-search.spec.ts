import type { Locator, Page } from '@playwright/test'

import { wikiSearchResult } from '../factories/wiki.factory'
import { expect, test } from '../fixtures/auth.fixture'
import { stubChat } from '../fixtures/mobile.fixture'
import { measureBox } from '../fixtures/wait'
import { mockWikiNoSpaces } from '../fixtures/wiki-mock'

// global-search.spec.ts — 통합 검색 팔레트(WP-1353)의 브라우저 판정분.
// 탭 순서·묶음·키보드 이동·최근 검색·AI 요청 같은 동작은 vitest(src/components/search/SearchPalette.test.tsx)가 지킨다.
// 여기서는 jsdom 이 잴 수 없는 기하(트리거와 페이지 헤더 버튼이 겹치지 않음, 팔레트 폭·가운데)와
// 실제 키보드 입력(「/」 단축키, 입력 중 「/」 무시, Esc)만 본다. 한 글자·빈 입력은 요청을 보내지 않으므로 검색 API 모킹이 필요 없다.

/**
 * 모든 검색 제공자(searchProviders)의 URL 에 성공한 0건 응답을 준다 — 검색 API 가 실패하면 결과 없음이 아닌 「다시 시도」가 나온다.
 * 특정 앱의 결과가 필요하면 이 뒤에 page.route 를 걸어 덮어쓴다(나중에 건 것이 이긴다).
 */
async function mockEmptySearch(page: Page) {
  // 페이지형 응답은 앱마다 모양이 달라(items·content) 두 모양을 함께 담은 빈 페이지를 준다. 목록형은 빈 배열.
  const emptyPage = { items: [], content: [], hasMore: false, nextCursor: null, truncated: false, page: 0, size: 20, totalElements: 0, totalPages: 0 }
  const emptyBodies: Record<string, unknown> = {
    '/messaging/channels': [],
    '/messaging/channels/discover': [],
    '/messaging/dms': [],
    '/wiki/search': [],
    '/search/messages': emptyPage,
    '/search/mail': emptyPage,
    '/search/drive': emptyPage,
    '/search/ai-conversations': emptyPage,
    '/search/board-posts': emptyPage,
    '/me/issues': emptyPage,
    '/contacts': emptyPage,
    '/calendar/events/search': emptyPage,
    '/projects': emptyPage,
  }
  const apiPath = (url: URL) => url.pathname.replace(/^.*\/api\/v1/, '')
  await page.route(
    (url) => apiPath(url) in emptyBodies,
    (route) => {
      const body = emptyBodies[apiPath(new URL(route.request().url()))]
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )
}

for (const width of [1024, 1280]) {
  test(`${width}px 에서 검색 트리거는 페이지 헤더 버튼과 겹치지 않고 팔레트는 폭 680px 이하로 가운데 선다`, { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/')
    const header = page.getByTestId('canvas-header')
    await expect(header).toBeVisible()

    // 트리거 32px 원형 — TopCenterSlot 의 150px 계산(검색·도움말 「?」 각 32px, WP-1505)과 맞물리는 크기(WP-1415).
    const toggle = page.getByTestId('global-search-toggle')
    const t = await measureBox(toggle, 'global-search-toggle')
    expect(Math.round(t.width)).toBe(32)
    expect(Math.round(t.height)).toBe(32)

    // 헤더 안 모든 보이는 버튼과 가로로 겹치지 않는다(세로가 겹치는 줄만 비교).
    await expect(async () => {
      const buttons = await header.getByRole('button').all()
      for (const b of buttons) {
        const box = await b.boundingBox()
        if (!box || box.width === 0) continue
        const overlapsX = box.x < t.x + t.width && box.x + box.width > t.x
        const overlapsY = box.y < t.y + t.height && box.y + box.height > t.y
        expect(overlapsX && overlapsY, `헤더 버튼(${box.x},${box.y})이 검색 트리거를 덮는다`).toBe(false)
      }
    }).toPass()

    await toggle.click()
    const palette = page.getByTestId('global-search')
    await expect(palette).toBeVisible()
    await expect(async () => {
      const p = await measureBox(palette, 'global-search')
      expect(p.width).toBeLessThanOrEqual(680)
      // 화면 가운데 — 좌우 여백이 같다(±2px).
      expect(Math.abs(p.x + p.width / 2 - width / 2)).toBeLessThanOrEqual(2)
    }).toPass()
  })
}

test('「/」 로 팔레트가 열리고 입력 중 「/」 는 글자로 들어가며 Esc 로 닫힌다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await expect(page.getByTestId('global-search-toggle')).toBeVisible()
  await page.locator('body').press('/')
  const input = page.getByTestId('global-search-input')
  await expect(input).toBeFocused()

  // 입력 중의 「/」 는 단축키가 아니라 글자다(한 글자라 검색 요청도 가지 않는다).
  await page.keyboard.press('/')
  await expect(input).toHaveValue('/')

  await page.keyboard.press('Escape')
  await expect(page.getByTestId('global-search')).toHaveCount(0)
})

test('다른 입력칸에 글을 쓰는 중의 「/」 는 팔레트를 열지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await page.goto('/')
  await expect(page.getByTestId('global-search-toggle')).toBeVisible()
  // 화면에 입력칸이 있다고 가정하지 않고 하나 심어 포커스를 둔다.
  await page.evaluate(() => {
    const el = document.createElement('input')
    el.id = 'probe-input'
    document.body.appendChild(el)
    el.focus()
  })
  await page.keyboard.press('/')
  await expect(page.locator('#probe-input')).toHaveValue('/')
  await expect(page.getByTestId('global-search')).toHaveCount(0)
})

test(
  'globalSearch_nonModal_toggleKeepsInputFocus_backdropClickCloses — 열린 채 트리거를 눌러도 입력 포커스·값이 유지되고 딤 배경 클릭은 닫기만 한다',
  { tag: '@input' },
  async ({ authenticatedPage: page }) => {
    // WP-2534 — 팔레트를 modal={false} 로 열어도(문서 전체 스타일 재계산을 피하려는 것) 사용자가 보는 동작은 modal 과 같아야 한다.
    // 포커스 이동·실제 마우스 누름은 happy-dom 같은 DOM 에뮬레이션(vitest dom 프로젝트)이 재현하지 못하므로 브라우저로 본다.
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const toggle = page.getByTestId('global-search-toggle')
    await expect(toggle).toBeVisible()

    // 딤 배경 아래 화면이 눌렸는지 보려고 뷰포트 오른쪽 아래 모서리(왼쪽 레일·가운데 팔레트·상단 트리거와 먼 곳)에 눌림 횟수를 세는 단추를 심는다.
    // z-index 40 은 딤 배경(z-50)보다 낮고 일반 화면보다 높아, 딤 배경이 가로채면 세지 않고 배경이 새면 센다.
    // 심은 자리는 뷰포트(1440x900) 안에서 PROBE_X·PROBE_Y 를 덮는다.
    const PROBE_X = 1400
    const PROBE_Y = 860
    await page.evaluate(() => {
      const probe = document.createElement('button')
      probe.id = 'under-backdrop-probe'
      probe.dataset.clicks = '0'
      probe.style.cssText = 'position:fixed;right:0;bottom:0;width:120px;height:120px;z-index:40'
      probe.addEventListener('click', () => {
        probe.dataset.clicks = String(Number(probe.dataset.clicks) + 1)
      })
      document.body.appendChild(probe)
    })
    // 프로브가 스스로 검증되게 한다 — 팔레트를 열기 전에는 클릭 좌표의 맨 위 요소가 프로브다(다른 요소가 덮고 있으면
    // 「눌리지 않았다」 단언이 헛통과한다). 따라서 딤 배경이 없거나 클릭을 통과시키면 같은 클릭이 프로브에 닿는다.
    await expect
      .poll(() => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [PROBE_X, PROBE_Y]))
      .toBe('under-backdrop-probe')

    // ① 열면 입력이 포커스를 갖고 글자가 들어간다.
    await toggle.click()
    const palette = page.getByTestId('global-search')
    const input = page.getByTestId('global-search-input')
    await expect(palette).toBeVisible()
    await expect(input).toBeFocused()
    await page.keyboard.type('ab')
    await expect(input).toHaveValue('ab')

    // ④ 열려 있는 동안 body 에 pointer-events:none 이 없다 — modal 이면 Radix 가 달아 문서 전체를 다시 계산하게 만든다.
    await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe('none')

    // ② 열린 채 트리거를 한 번 더 눌러도 팔레트가 열려 있고, 포커스(입력)·값이 유지되며 이어 친 글자가 입력에 들어간다.
    await toggle.click()
    await expect(palette).toBeVisible()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('ab')
    await page.keyboard.type('cd')
    await expect(input).toHaveValue('abcd')

    // ③ 딤 배경(오른쪽 아래 모서리)을 실제 마우스로 누르면 팔레트가 닫히고, 아래 화면의 단추는 눌리지 않았으며 주소도 그대로다.
    // 열려 있는 동안 그 좌표의 맨 위 요소는 딤 배경이어야 한다(배경이 없으면 이 단언이 실패한다).
    await expect
      .poll(() => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute('data-slot'), [PROBE_X, PROBE_Y]))
      .toBe('dialog-overlay')
    const urlBefore = page.url()
    await page.mouse.click(PROBE_X, PROBE_Y)
    await expect(palette).toHaveCount(0)
    await expect(page.locator('#under-backdrop-probe')).toHaveAttribute('data-clicks', '0')
    expect(page.url()).toBe(urlBefore)
  },
)

test(
  'globalSearch_nonModal_pageInert_shiftTabFromContainerStaysOutOfPage — 팔레트가 열린 동안 페이지 영역은 inert 라 Shift+Tab·Tab 이 딤 뒤 페이지로 새지 않는다',
  { tag: '@input' },
  async ({ authenticatedPage: page }) => {
    // WP-2534 리뷰 수정 — modal={false} 로 Radix 의 포커스 가두기·바깥 숨기기가 없어진 만큼 페이지 영역을 inert 로 막는다.
    // 포커스 이동·실제 키 입력은 DOM 에뮬레이션이 재현하지 못하므로 브라우저로 본다.
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByTestId('global-search-toggle')).toBeVisible()
    const rootInert = () =>
      page.evaluate(() => {
        const root = document.querySelector('[data-ai-page-root]')
        // 오른쪽 도킹 칸(data-ai-dock)은 AI 패널이 늦게 그려져 칸 자체는 막지 않고 안으로 내려간다(inertPageArea), 상단 틀(data-ai-chip, WP-2925)은 셸 안이어도 건너뛴다 — 레일·본문·건너뛰기 링크만 본다.
        return root ? Array.from(root.children).filter((el) => !el.matches('[data-ai-dock], [data-ai-chip]')).map((el) => (el as HTMLElement).inert) : []
      })
    // 열기 전에는 막히지 않는다.
    expect((await rootInert()).length).toBeGreaterThan(0)
    expect((await rootInert()).every((v) => v === false)).toBe(true)

    await page.getByTestId('global-search-toggle').click()
    const palette = page.getByTestId('global-search')
    await expect(palette).toBeVisible()
    await expect(page.getByTestId('global-search-input')).toBeFocused()
    // 열린 동안 페이지 영역(레일·본문)은 모두 inert.
    await expect.poll(async () => (await rootInert()).every((v) => v === true)).toBe(true)

    // 리뷰가 지적한 경로 — 팔레트 안 빈 곳(컨테이너)에 포커스가 간 뒤 Shift+Tab/Tab 을 눌러도 페이지 영역으로 가지 않는다.
    await palette.focus()
    // 상단 틀(셸 안이지만 inert 대상 아님)을 지나서도 레일·본문으로 들어가지 않는지 보도록 충분히 누른다.
    // WP-2925 리뷰 후속 — 포커스가 든 셸 자식을 직접 찾아 판정한다. 봐주는 곳은 셸 직속 상단 틀 하나뿐이라,
    // 틀이 본문(main)·레일 안으로 옮겨 가면 그 안의 칩·검색·「?」도 페이지 영역으로 잡힌다.
    for (const key of [...Array(12).fill('Shift+Tab'), ...Array(12).fill('Tab')]) {
      await page.keyboard.press(key)
      const where = await page.evaluate(() => {
        const root = document.querySelector('[data-ai-page-root]')
        const active = document.activeElement
        if (!root || !active || !root.contains(active)) return 'outside'
        const branch = Array.from(root.children).find((el) => el.contains(active))
        if (branch?.matches('[data-ai-chip]')) return 'top-frame'
        return branch?.tagName.toLowerCase() === 'main' ? 'main' : 'page'
      })
      expect(['outside', 'top-frame'], `${key} 뒤 포커스가 레일·본문 등 페이지 영역(${where})이면 안 된다`).toContain(where)
    }

    // 닫으면 풀린다.
    await page.keyboard.press('Escape')
    await expect(palette).toHaveCount(0)
    await expect.poll(async () => (await rootInert()).every((v) => v === false)).toBe(true)
  },
)

test(
  'globalSearch_emptyText_longTokenWraps — 공백 없는 200자 검색어에도 결과 없음 문구가 팔레트 폭 안에서 줄바꿈된다',
  { tag: '@layout' },
  async ({ authenticatedPage: page }) => {
    // WP-3246 — 공백 없는 긴 검색어가 overflow:hidden 팔레트 밖으로 넘쳐 문구 끝(「맞는 것이 없습니다」)이 잘리던 결함.
    // jsdom 은 넘침(scrollWidth·박스 폭)을 못 재므로 브라우저로 본다.
    await page.setViewportSize({ width: 1280, height: 800 })
    await mockEmptySearch(page)
    await page.goto('/')
    await page.getByTestId('global-search-toggle').click()
    const palette = page.getByTestId('global-search')
    await expect(palette).toBeVisible()
    await page.getByTestId('global-search-input').fill('a'.repeat(200))

    // 문구 요소가 자기 폭 안에서 줄바꿈되고(넘침 없음), 팔레트 오른쪽 끝을 넘지 않으며, 끝 글자까지 그려졌는지 본다.
    const expectWrapped = async (text: ReturnType<typeof page.locator>) => {
      await expect(text).toBeVisible()
      await expect(async () => {
        const overflow = await text.evaluate((el) => el.scrollWidth - el.clientWidth)
        expect(overflow, '문구가 자기 폭보다 넓게 넘친다').toBeLessThanOrEqual(0)
        const t = await measureBox(text, 'global-search-empty')
        const p = await measureBox(palette, 'global-search')
        expect(t.x + t.width, '문구가 팔레트 오른쪽 밖으로 나간다').toBeLessThanOrEqual(p.x + p.width + 1)
        expect((await text.innerText()).trim().endsWith('맞는 것이 없습니다')).toBe(true)
      }).toPass()
    }

    // 전체 탭
    await expectWrapped(page.getByTestId('global-search-empty'))
    // 앱별(작업) 탭 — flex 컨테이너 안 <p>
    await page.getByRole('tab', { name: '작업' }).click()
    await expectWrapped(page.getByTestId('global-search-empty').locator('p'))
  },
)

// WP-3385 — 말줄임이 어느 조각에서 일어나는지와 줄의 넘침은 jsdom 이 잴 수 없어 브라우저로 본다.
for (const width of [1280, 390]) {
  test(`${width}px 에서 노트 결과의 긴 경로는 바로 위 노트 이름을 남기고 줄 안에서 줄어든다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width, height: 800 })
    await stubChat(page)
    await mockWikiNoSpaces(page, 999)
    await mockEmptySearch(page)
    const ancestors = ['제품 기획팀 2026년 하반기 운영 자료', '고객사별 정기 미팅과 후속 조치 모음', '아이에이클라우드']
    const longParent = '가'.repeat(80)
    await page.route(
      (url) => url.pathname === '/api/v1/wiki/search',
      (route) =>
        route.fulfill({
          json: [
            wikiSearchResult({ id: 101, title: '회의록', ancestorTitles: ancestors }),
            wikiSearchResult({ id: 102, title: '회의록', ancestorTitles: [longParent] }),
            wikiSearchResult({ id: 103, title: '회의록', spaceName: '팀', ancestorTitles: ['주간 회의록 12월'] }),
            wikiSearchResult({ id: 104, title: '회의록', spaceName: '팀', ancestorTitles: ['팀', '회의록'] }),
          ],
        }),
    )
    await page.goto('/wiki')
    // 휴대폰 셸에는 상단 트리거가 없어 헤더 🔍 로 연다 — 둘 다 노트 탭에서 시작한다.
    await page.getByTestId(width < 1024 ? 'mobile-search-button' : 'global-search-toggle').click()
    await page.getByTestId('global-search-input').fill('회의')
    const palette = page.getByTestId('global-search')

    // 꼬리가 잘린 폭 — 소수점으로 잰다. scrollWidth·clientWidth 는 정수라, 1px 미만으로 줄어 끝 글자가 … 로 바뀐 것을 놓친다.
    const clippedWidth = (el: Locator) =>
      el.evaluate((node) => {
        const range = document.createRange()
        range.selectNodeContents(node)
        return range.getBoundingClientRect().width - node.getBoundingClientRect().width
      })

    // 경로의 글자 조각 — [앞부분(공간 이름부터), 꼬리(바로 위 노트 이름)]
    const pieces = (path: Locator) => path.locator('span:not(:has(span))')

    const row = page.getByTestId('global-search-hit-wiki:101')
    const path = row.getByTitle(['팀 위키', ...ancestors].join(' › '))
    await expect(path).toBeVisible()
    await expect(pieces(path)).toHaveCount(2)
    const head = pieces(path).first()
    const tail = pieces(path).last()
    await expect(async () => {
      // 앞부분은 줄어들고, 바로 위 노트 이름은 잘리지 않는다.
      expect(await head.evaluate((el) => el.scrollWidth - el.clientWidth), '앞부분이 줄지 않았다').toBeGreaterThan(0)
      // 허용 오차 0.02px 는 배치 단위(1/64px ≒ 0.016px)의 반올림만 받아 준다.
      expect(await clippedWidth(tail), '바로 위 노트 이름이 잘렸다').toBeLessThanOrEqual(0.02)
    }).toPass()

    // 앞부분이 짧고 자리가 충분한 경로는 어느 조각도 잘리지 않는다 — 앞부분에 남기는 폭이 꼬리를 깎지 않는다.
    for (const [id, title] of [[103, '팀 › 주간 회의록 12월'], [104, '팀 › 팀 › 회의록']] as const) {
      const short = pieces(page.getByTestId(`global-search-hit-wiki:${id}`).getByTitle(title))
      await expect(short).toHaveCount(2)
      for (const piece of await short.all()) {
        expect(await clippedWidth(piece), `짧은 경로가 잘렸다: ${title}`).toBeLessThanOrEqual(0.02)
      }
      // 경로 폭은 글자 폭 그대로다 — 빈 폭이 남으면 오른쪽 끝이 다른 줄과 어긋난다.
      const box = await measureBox(page.getByTestId(`global-search-hit-wiki:${id}`).getByTitle(title), title)
      const last = await measureBox(short.last(), `${title} 꼬리`)
      expect(box.x + box.width - (last.x + last.width), `경로 오른쪽에 빈 폭이 있다: ${title}`).toBeLessThanOrEqual(1.1)
    }

    // 부모 이름 하나가 줄보다 길어도 줄과 경로가 팔레트 밖으로 넘치지 않는다.
    const longRow = page.getByTestId('global-search-hit-wiki:102')
    const longPath = longRow.getByTitle(`팀 위키 › ${longParent}`)
    await expect(async () => {
      // 공간 이름이 일부라도 보인다 — 0px 로 줄면 공간이 다른 같은 제목 노트가 다시 똑같아 보인다. 24px 은 12px 글자 두 자 폭.
      const space = await measureBox(pieces(longPath).first(), '공간 이름')
      expect(space.width, '공간 이름이 사라졌다').toBeGreaterThanOrEqual(24)
      const p = await measureBox(palette, 'global-search')
      for (const [name, el] of [['행', longRow], ['경로', longPath]] as const) {
        const box = await measureBox(el, name)
        expect(box.x + box.width, `${name} 오른쪽 끝이 팔레트 밖`).toBeLessThanOrEqual(p.x + p.width + 1)
      }
      expect(await longRow.evaluate((el) => el.scrollWidth - el.clientWidth), '행 내용이 넘친다').toBeLessThanOrEqual(0)
    }).toPass()
  })
}
