// 노트 HTML 블록 높이(WP-2626) — 편집기에서 정적 문서가 내용 높이만큼 펼쳐져 안쪽 스크롤바가 없는지, 예전 상한(1200px)을 넘는 긴 문서도 끝까지 펼쳐지는지,
// 100vh 문서가 블록을 끝없이 키우지 않는지(@layout — 실제 레이아웃·iframe 높이를 재야 한다).
// 높이 보고는 iframe 이 문서에 붙은 뒤 받아야 하는데 tiptap NodeView 는 React 가 먼저 그리고 ProseMirror 가 나중에 붙인다 — 등록 시점(watchEmbedFrame)·
// 되먹임 판정(안 문서 스크립트 HTML_EMBED_HEIGHT_SCRIPT)은 wikiHtmlEmbedFrame.test.ts 가 지킨다.
import type { Locator, Page } from '@playwright/test'

import { expect, test } from '../../fixtures/auth.fixture'
import { mockWikiPageEditor, openWikiEditor } from '../../fixtures/wiki-mock'

/** 높이 px 의 정적 상자 하나 — 스크립트·100vh 없음. */
const tallSource = (px: number) => `<div id="tall" style="height:${px}px;background:#eef">긴 문서 ${px}px</div>`

/** iframe 안 문서가 넘치는 높이(px) — 0 이면 안쪽 세로 스크롤바가 없다. */
const innerOverflow = (page: Page) =>
  page
    .frameLocator('[data-testid="wiki-html-embed-frame"]')
    .locator('html')
    .evaluate((el) => el.scrollHeight - el.clientHeight)

/** 앞 문단 + HTML 블록 + 뒤 문단 노트를 편집기로 연다. */
async function openWithSource(page: Page, pageId: number, source: string) {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockWikiPageEditor(page, {
    spaceId: 1,
    pageId,
    title: '높이 블록',
    body: ['앞 문단', '', '```html-embed', source, '```', '', '뒤 문단'].join('\n'),
    role: 'EDITOR',
  })
  await openWikiEditor(page, { spaceId: 1, pageId })
  return page.getByTestId('wiki-html-embed-frame')
}

test.describe('노트 HTML 블록 높이 (WP-2626)', () => {
  test('노트를 새로 열면 정적 문서가 내용 높이만큼 펼쳐진다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const iframe = await openWithSource(page, 81, tallSource(900))
    await expect(page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#tall')).toHaveText('긴 문서 900px')
    // 기본 높이(400px)에 머물지 않고 내용(900px)만큼 — 안쪽 스크롤이 필요 없다.
    await expect.poll(async () => (await iframe.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(900)
    // 테두리(위아래 2px)만큼 안쪽이 모자라 늘 스크롤바가 생기던 것도 막는다.
    await expect.poll(() => innerOverflow(page)).toBeLessThanOrEqual(0)
  })

  test('예전 상한(1200px)을 넘는 긴 문서도 끝까지 펼쳐져 안쪽 스크롤이 없다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const iframe = await openWithSource(page, 82, tallSource(2600))
    await expect.poll(async () => (await iframe.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(2600)
    // iframe 안 문서가 자기 높이 그대로 보인다 — 스크롤 높이가 보이는 높이를 넘지 않는다.
    await expect.poll(() => innerOverflow(page)).toBeLessThanOrEqual(0)
  })

  /**
   * iframe 높이가 더 늘지 않을 때까지 기다린 뒤 그 높이를 돌려준다 — 되먹임 판정이 멈출 시간을 주고(보고→키움 반복은 수백 ms 안에 끝난다) 두 번 연달아 같으면 멈춘 것으로 본다.
   * 먼저 기본 높이(400px)를 넘을 때까지 기다린다 — 안 그러면 높이 보고가 한 번도 안 와 기본 높이에 머문 채도 「멈췄다」로 통과한다.
   */
  async function settledHeight(iframe: Locator) {
    await expect.poll(async () => (await iframe.boundingBox())?.height ?? 0, { timeout: 20000 }).toBeGreaterThan(400)
    let prev = -1
    await expect
      .poll(async () => {
        const h = (await iframe.boundingBox())?.height ?? 0
        const stable = h === prev
        prev = h
        return stable
      }, { intervals: [600], timeout: 20000 })
      .toBe(true)
    return (await iframe.boundingBox())!.height
  }

  test('100vh 문서는 블록을 끝없이 키우지 않고 몇 칸 안에서 멈춘다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const iframe = await openWithSource(page, 83, '<body style="min-height:100vh;margin:8px"><p id="v">100vh 문서</p></body>')
    await expect(page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#v')).toHaveText('100vh 문서')
    const height = await settledHeight(iframe)
    // 보고가 와 기본 높이(400px)를 넘었고(settledHeight 가 먼저 기다린다), 100vh+여백이 첫 응답 단계 한 칸 뒤 같은 비(성장 폭 = 뷰포트 변화 폭)를 알아 건너뛰고
    // 건너뛴 높이의 시험 보고 한 칸에서 멈춘다 — 끝없이 자라지 않는다. 실측 474px(세 번 모두 같다, 테두리 2px 포함). 한 칸(약 16px)만 더 자라도 490px 이라 480 이하로 잡는다.
    expect(height).toBeGreaterThan(400)
    expect(height).toBeLessThanOrEqual(480)
  })

  test('높이에 의존하는 200vh 문서도 정해진 횟수만 키우고 멈춘다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const iframe = await openWithSource(page, 84, '<body style="margin:0"><div id="v" style="height:200vh">200vh 문서</div></body>')
    await expect(page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#v')).toHaveText('200vh 문서')
    // 키울 때마다 문서가 두 배가 되는 최악 경우 — 첫 보고(800px)와 한 칸(1600px) 뒤 성장 폭이 뷰포트 변화 폭의 같은 배수(2배)임을 알아 건너뛰고, 건너뛴 높이를 스스로 다시 재 시험 보고 한 번(3200px)에서 멈춘다.
    // 실측 3202px(테두리 2px 포함, 세 번 같다 — 비례 판정 이전 규칙에서는 6402px). 시험 뒤 6400px 도 같은 비라 건너뛰고 시험 기회도 없어 더 두 배가 되지 않는다. 부모의 다시 보내기 요청도 이를 지우지 않는다.
    const height = await settledHeight(iframe)
    expect(height).toBeGreaterThan(400)
    expect(height).toBeLessThanOrEqual(3300)
  })

  test('자식 요소가 많은(span 3000개) 100vh 문서도 같은 상한에서 멈춘다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 자식 요소가 많은 문서도 100vh 되먹임이 비례 판정으로 같은 칸 수에서 멈춘다.
    const items = '<span>x</span>'.repeat(3000)
    const iframe = await openWithSource(page, 85, `<body style="margin:8px"><div id="v" style="height:100vh">${items}</div></body>`)
    await expect(page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#v span')).toHaveCount(3000)
    const height = await settledHeight(iframe)
    // 실측 450px(세 번 모두 같다, 테두리 2px 포함 — 100vh + 8px 마진 꼴이라 응답 단계 한 칸과 시험 보고 한 칸 뒤 멈춘다). 한 칸(약 16px)만 더 자라도 466px 이라 460 이하로 잡는다.
    expect(height).toBeGreaterThan(400)
    expect(height).toBeLessThanOrEqual(460)
  })
})
