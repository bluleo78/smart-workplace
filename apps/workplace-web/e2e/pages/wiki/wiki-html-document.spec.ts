// 노트 「HTML 문서」 페이지(WP-1307) — 라우트 → 페이지 조회(kind HTML) → 격리 iframe 이 실제 브라우저에서 이어지는지(@wiring).
// 편집 잠금(WP-1308) — 두 창(두 사람)에서 A 가 편집하면 B 화면에 「편집 중」 띠가 SSE 로 바로 뜨고, A 가 저장하면 띠가 사라져 B 가 편집할 수 있다(@flow).
// 보이는 화면 편집(WP-1309) — 글자를 눌러 고치고 서식·붙여넣기·Enter 새 문단을 넣어 저장하면 고친 글자만 원본에 들어간다(@input).
// 떠 있는 서식 도구가 고치는 글자와 바로 위 이름표를 가리지 않는다(@layout — 자리 고르기 자체는 htmlTextEdit.test 의 wpBarPos).
// 편집 중 창 폭이 lg 경계를 넘어 iframe 이 다시 로드돼도 고친 글자가 화면과 저장 결과에 남는다(@platform, WP-3478).
// 「수정 잠금」 스위치를 키보드로 켜고 꺼도 초점이 스위치에 남는다(WP-3554, @input — 꺼진 단추의 초점이 body 로 떨어지는 것은 브라우저만 재현한다).
// 보기/편집/소스 권한·저장 payload·409·잠금 띠·이어 고치기·잠금 풀기·내려받기 형식·버전 미리보기는
// src/components/wiki/html-document/WikiHtmlDocumentView.test.tsx 가 지킨다.
// 문서 안 목차 링크를 누른 뒤에도 모바일 ‹ 한 번에 목록으로 돌아간다(WP-3454, @platform — iframe 이동이 쌓는 실제 브라우저 기록).
import type { Page } from '@playwright/test'

import type { WikiHtmlLockStatus } from '../../../src/types/wiki'
import { wikiHtmlLock, wikiHtmlPageDetail, wikiPageSummary, wikiSpace } from '../../factories/wiki.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { pushHeldEvents } from '../../fixtures/gatedEvents'
import { historyKey } from '../../fixtures/history'
import { gate, resizeAndAwaitReload, retryOnNavigation } from '../../fixtures/wait'
import { mockHtmlScriptsCheck, turnOnNoteScripts } from '../../fixtures/wiki-mock'

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

test('HTML 문서 주소를 열면 원본이 멈춘 채 격리 iframe 에 그려지고, 스크립트 스위치를 켜면 스크립트까지 돌며, sandbox 에 allow-same-origin 이 없다', { tag: ['@wiring', '@smoke'] }, async ({
  authenticatedPage: page,
}) => {
  const detail = wikiHtmlPageDetail({
    id: 9,
    html: '<!doctype html><html><body><h1 id="t">매출 차트</h1><script>document.getElementById("t").textContent = "스크립트 실행됨"</script></body></html>',
  })
  await page.route('**/api/v1/wiki/spaces', (r) => r.fulfill(json([wikiSpace({ id: 1, name: '팀 노트', role: 'OWNER' })])))
  await page.route('**/api/v1/wiki/spaces/1/pages', (r) => r.fulfill(json([wikiPageSummary({ id: 9, title: detail.title, kind: 'HTML' })])))
  await page.route('**/api/v1/wiki/pages/9?*', (r) => r.fulfill(json(detail)))
  await page.route('**/api/v1/wiki/pages/9/html-lock', (r) => r.fulfill(json(wikiHtmlLock())))
  // 스크립트가 든 문서는 본문 위 줄이 노트 스크립트 점검을 조회한다(WP-1290) — 목이 없으면 503 이라 「점검 행 없음」으로 답한다.
  await mockHtmlScriptsCheck(page)

  await page.goto('/wiki/spaces/1/pages/9')
  const frame = page.getByTestId('wiki-html-frame')
  await expect(frame).toBeVisible()
  // 스크립트가 든 문서는 멈춘 채 그려진다(WP-1290) — sandbox 에 allow-scripts 가 없고, 스위치를 켜야 돈다.
  await expect(frame).not.toHaveAttribute('sandbox', /(^|\s)allow-scripts(\s|$)/)
  await turnOnNoteScripts(page)
  // 스크립트가 돈 결과가 iframe 안에 보인다.
  await expect(frame.contentFrame().locator('#t')).toHaveText('스크립트 실행됨')
  await expect(frame).toHaveAttribute('sandbox', /(^|\s)allow-scripts(\s|$)/)
  await expect(frame).not.toHaveAttribute('sandbox', /allow-same-origin/)
  // 트리 행에 HTML 표시가 붙는다.
  await expect(page.getByTestId('wiki-tree-html-badge-9')).toHaveText(/HTML/)
})

/** 두 사람이 함께 보는 서버 흉내 — 원본·version·잠금 쥔 사람. 바뀌면 다른 창에 SSE(wiki.page.lock·wiki.page.updated)를 밀어 넣는다. */
type Person = { id: number; name: string; page: Page }

test('A 가 편집하면 B 화면에 「편집 중」 띠가 바로 뜨고 편집이 막히며, A 가 저장하면 띠가 사라지고 B 가 새 원본으로 편집할 수 있다', { tag: '@flow' }, async ({
  authenticatedPage: aPage,
  newAuthedPage,
}) => {
  const KIM = { id: 2, name: '김민지' }
  const bPage = await newAuthedPage({ user: KIM })
  const people: Person[] = [
    { id: 1, name: '테스트 사용자', page: aPage },
    { id: KIM.id, name: KIM.name, page: bPage },
  ]
  const server = { html: '<!doctype html><html><body><h1>처음 원본</h1></body></html>', version: 3, holder: null as Person | null }
  const statusFor = (me: Person): WikiHtmlLockStatus =>
    server.holder
      ? wikiHtmlLock({ locked: true, mine: server.holder.id === me.id, holderId: server.holder.id, holderName: server.holder.name })
      : wikiHtmlLock()
  // 잠금 이벤트는 바뀐 뒤의 잠금(쥔 사람)을 싣는다 — 받는 화면이 다시 받지 않고 띠를 바꾼다(서버 WikiSseDispatcher.onHtmlLockChanged).
  const frame = (event: string) => {
    const held = server.holder
    const lock =
      event === 'wiki.page.lock'
        ? held
          ? { locked: true, holderId: held.id, holderName: held.name, acquiredAt: '2026-11-02T09:00:00Z', expiresAt: '2026-11-02T09:10:00Z' }
          : { locked: false, holderId: null, holderName: null, acquiredAt: null, expiresAt: null }
        : {}
    return `event: ${event}\ndata: ${JSON.stringify({ spaceId: 1, pageId: 9, actorId: 0, ...lock })}\n\n`
  }
  /** 다른 창들에 이벤트를 보낸다(서버 WikiSseDispatcher 처럼). */
  const notifyOthers = async (me: Person, ...events: string[]) => {
    for (const other of people.filter((p) => p !== me)) {
      for (const e of events) await pushHeldEvents(other.page, frame(e))
    }
  }

  for (const me of people) {
    const p = me.page
    await p.route('**/api/v1/wiki/spaces', (r) => r.fulfill(json([wikiSpace({ id: 1, name: '팀 노트', role: 'EDITOR' })])))
    await p.route('**/api/v1/wiki/spaces/1/pages', (r) => r.fulfill(json([wikiPageSummary({ id: 9, title: '분기 대시보드', kind: 'HTML' })])))
    await p.route((u) => u.pathname === '/api/v1/wiki/pages/9', (r) =>
      r.fulfill(json(wikiHtmlPageDetail({ id: 9, html: server.html, version: server.version }))))
    await p.route((u) => u.pathname === '/api/v1/wiki/pages/9/html-lock', async (r) => {
      const method = r.request().method()
      if (method === 'GET') return r.fulfill(json(statusFor(me)))
      if (method === 'POST') {
        if (server.holder && server.holder.id !== me.id) {
          return r.fulfill({ status: 409, json: { status: 409, message: `${server.holder.name} 님이 편집 중입니다`, errors: { code: 'HTML_LOCKED', holderName: server.holder.name } } })
        }
        server.holder = me
        await r.fulfill(json({ token: `tok-${me.id}`, lock: statusFor(me), draft: null }))
        return notifyOthers(me, 'wiki.page.lock')
      }
      if (method === 'PUT') return r.fulfill(json(statusFor(me)))
      if (server.holder?.id === me.id) server.holder = null
      await r.fulfill({ status: 204, body: '' })
      return notifyOthers(me, 'wiki.page.lock')
    })
    await p.route((u) => u.pathname === '/api/v1/wiki/pages/9/html', async (r) => {
      const body = r.request().postDataJSON() as { html: string; version: number; lockToken?: string }
      // 편집 「저장」은 이 세션 표지를 싣는다 — 없거나 다르면 누가 편집 중일 때 막힌다(서버와 같다).
      if (server.holder && body.lockToken !== `tok-${server.holder.id}`) {
        return r.fulfill({ status: 409, json: { status: 409, message: `${server.holder.name} 님이 편집 중입니다`, errors: { code: 'HTML_LOCKED' } } })
      }
      server.html = body.html
      server.version += 1
      server.holder = null // 저장이 잠금을 푼다.
      await r.fulfill(json(wikiHtmlPageDetail({ id: 9, html: server.html, version: server.version })))
      return notifyOthers(me, 'wiki.page.lock', 'wiki.page.updated')
    })
  }

  await aPage.goto('/wiki/spaces/1/pages/9')
  await bPage.goto('/wiki/spaces/1/pages/9')
  await expect(bPage.getByTestId('wiki-html-frame')).toBeVisible()
  await expect(bPage.getByTestId('wiki-html-mode-edit')).toBeEnabled()

  // A 가 편집을 시작한다 → B 화면에 띠, 편집·다시 올리기가 막힌다.
  await aPage.getByTestId('wiki-html-mode-edit').click()
  // 「편집」은 보이는 화면 편집부터(WP-1309) — 소스로 고치려면 「소스」로 옮긴다.
  await expect(aPage.getByTestId('wiki-html-visual-frame')).toBeVisible()
  await aPage.getByTestId('wiki-html-mode-source').click()
  const source = aPage.getByTestId('wiki-html-source')
  await expect(source).toHaveValue(/처음 원본/)
  await expect(bPage.getByTestId('wiki-html-lock-banner')).toHaveText(/테스트 사용자 님이 편집 중입니다 — 저장될 때까지 보기만 할 수 있습니다/)
  await expect(bPage.getByTestId('wiki-html-mode-edit')).toBeDisabled()
  await expect(bPage.getByTestId('wiki-html-reupload')).toBeDisabled()

  // A 가 고쳐 저장한다 → B 띠가 사라지고 새 원본이 보인다.
  await source.fill('<!doctype html><html><body><h1>A 가 고친 원본</h1></body></html>')
  await aPage.getByTestId('wiki-html-source-save').click()
  await expect(aPage.getByTestId('wiki-html-frame')).toBeVisible()
  await expect(bPage.getByTestId('wiki-html-lock-banner')).toBeHidden()
  await expect(bPage.getByTestId('wiki-html-frame').contentFrame().locator('h1')).toHaveText('A 가 고친 원본')

  // 이제 B 가 편집할 수 있고, A 화면에 B 의 띠가 뜬다.
  await bPage.getByTestId('wiki-html-mode-edit').click()
  await expect(bPage.getByTestId('wiki-html-visual-frame').contentFrame().locator('h1')).toHaveText('A 가 고친 원본')
  await expect(aPage.getByTestId('wiki-html-lock-banner')).toHaveText(/김민지 님이 편집 중입니다/)
})

/**
 * 「편집」 E2E 공용 목 — 노트 공간·트리·HTML 페이지 조회·편집 잠금·저장(PUT html)을 흉내 낸다.
 * 돌려준 배열에는 저장 요청의 html 이 순서대로 쌓인다. hold 를 주면 저장 응답을 그것이 풀릴 때까지 붙잡는다.
 */
async function mockHtmlEditPage(page: Page, html: string, hold?: Promise<void>): Promise<string[]> {
  const saves: string[] = []
  const lock = wikiHtmlLock({ locked: true, mine: true, holderId: 1, holderName: '테스트 사용자' })
  await page.route('**/api/v1/wiki/spaces', (r) => r.fulfill(json([wikiSpace({ id: 1, name: '팀 노트', role: 'EDITOR' })])))
  await page.route('**/api/v1/wiki/spaces/1/pages', (r) => r.fulfill(json([wikiPageSummary({ id: 9, title: '회고', kind: 'HTML' })])))
  await page.route((u) => u.pathname === '/api/v1/wiki/pages/9', (r) => r.fulfill(json(wikiHtmlPageDetail({ id: 9, title: '회고', html, version: 3 }))))
  await page.route((u) => u.pathname === '/api/v1/wiki/pages/9/html-lock', (r) => {
    const method = r.request().method()
    if (method === 'POST') return r.fulfill(json({ token: 'tok-1', lock, draft: null }))
    if (method === 'DELETE') return r.fulfill({ status: 204, body: '' })
    return r.fulfill(json(method === 'PUT' ? lock : wikiHtmlLock()))
  })
  await page.route((u) => u.pathname === '/api/v1/wiki/pages/9/html', async (r) => {
    const body = r.request().postDataJSON() as { html: string }
    saves.push(body.html)
    await hold
    return r.fulfill(json(wikiHtmlPageDetail({ id: 9, title: '회고', html: body.html, version: 4 })))
  })
  await mockHtmlScriptsCheck(page)
  return saves
}

// 보이는 화면 편집(WP-1309) — iframe 안 글자 고치기 스크립트가 실제 마우스·키·붙여넣기를 받는지(@input).
// 되돌리기(직렬화)·정리기는 src/lib/htmlTextEditSource.test.ts, 메시지·저장 배선은 WikiHtmlDocumentView.test.tsx 가 지킨다.
test('「편집」에서 글자를 눌러 고치고, 서식 도구로 굵게·붙여넣기·Enter 새 문단을 넣어 저장하면 원본에는 고친 글자만 들어간다', { tag: ['@input', '@layout'] }, async ({
  authenticatedPage: page,
}) => {
  const html = [
    '<!doctype html><html><head><title>회고</title><style>.card{border:1px solid #ccc;padding:8px}</style></head><body>',
    '<h1 id="t">3분기 회고</h1><p id="p">출시 요약</p><div class="card"><div class="label" id="l">출시</div><div class="v" id="v">4건</div></div><div id="chart"></div>',
    `<script>document.getElementById('chart').innerHTML='<span id="rt">스크립트가 그림</span>'</script>`,
    '</body></html>',
  ].join('')
  const saves = await mockHtmlEditPage(page, html)

  await page.goto('/wiki/spaces/1/pages/9')
  // 스크립트를 켠 채 편집한다(WP-1290) — 스크립트가 그린 런타임 DOM 이 원본에 섞이지 않는지 본다(멈춘 채 편집은 우리 스크립트만 — 블록 E2E 가 본다).
  await turnOnNoteScripts(page)
  await page.getByTestId('wiki-html-mode-edit').click()
  await expect(page.getByTestId('wiki-html-title')).toHaveAccessibleName('페이지 제목')
  // 편집 칸은 키보드 포커스 링이 보인다(WP-3155, SC 2.4.7).
  const htmlTitle = page.getByTestId('wiki-html-title')
  expect(await htmlTitle.evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none')
  await htmlTitle.focus()
  await expect.poll(() => htmlTitle.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none')
  // Tab 으로 나갔다 되돌아와도 포커스 링이 보인다. 값은 바꾸지 않아 blur 가 저장 요청을 만들지 않는다.
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(htmlTitle).toBeFocused()
  await expect.poll(() => htmlTitle.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none')
  await htmlTitle.blur()
  await expect.poll(() => htmlTitle.evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none')
  const frame = page.frameLocator('[data-testid="wiki-html-visual-frame"]')
  await expect(frame.locator('#rt')).toHaveText('스크립트가 그림')
  const boxes = frame.locator('[data-wp-html-edit-layer] > div')

  // 올리면 고칠 수 있는 곳에 점선 — 스크립트가 그린 곳에는 없다.
  await frame.locator('#t').hover()
  await expect(boxes).toHaveCount(1)
  await frame.locator('#rt').hover()
  await expect(boxes).toHaveCount(0)
  await frame.locator('#rt').click()
  await expect(frame.locator('#rt')).not.toHaveAttribute('contenteditable', 'true')

  // 제목을 눌러 그 자리에서 고친다 — 떠 있는 서식 도구가 뜨고, 고른 글자를 「기울임」(제목은 이미 굵어 굵게는 문단에서 본다).
  await frame.locator('#t').click()
  await expect(frame.locator('#t')).toHaveAttribute('contenteditable', 'true')
  await expect(frame.locator('[data-wp-html-edit-bar]')).toBeVisible()
  await page.keyboard.press('End')
  await page.keyboard.type(' (최종)')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft')
  await frame.getByRole('button', { name: '기울임' }).click()
  await expect(frame.locator('#t')).toHaveText('3분기 회고 (최종)')
  await expect(frame.locator('#t i')).toHaveText('(최종)')
  // 이미 굵은 제목에서 고른 글자를 「굵게」 — 굵게가 꺼져 보통 굵기로 보이고, 저장하면 그대로 남는다(보이는 대로 저장).
  await page.keyboard.press('Home')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight')
  await frame.getByRole('button', { name: '굵게' }).click()
  await expect(frame.locator('#t span')).toHaveText('3분기')
  await expect(frame.locator('#t span')).toHaveCSS('font-weight', '400')

  // 카드 숫자에 웹에서 복사한 모양을 붙인다 — 글자색·굵게는 남고 스크립트는 걸러진다.
  await frame.locator('#v').click()
  // 서식 도구는 고치는 숫자도, 바로 위 이름표 글자도 가리지 않는다(라이브 검증에서 이름표가 가려졌다).
  const bar = frame.locator('[data-wp-html-edit-bar]')
  await expect(bar).toBeVisible()
  const rects = await frame.locator('body').evaluate(() => {
    const text = (sel: string) => {
      const r = document.createRange()
      r.selectNodeContents(document.querySelector(sel)!)
      const b = r.getBoundingClientRect()
      return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }
    }
    const b = document.querySelector('[data-wp-html-edit-bar]')!.getBoundingClientRect()
    return { bar: { left: b.left, top: b.top, right: b.right, bottom: b.bottom }, value: text('#v'), label: text('#l'), vw: innerWidth }
  })
  const hit = (a: typeof rects.bar, b: typeof rects.bar) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  expect(hit(rects.bar, rects.value)).toBe(false)
  expect(hit(rects.bar, rects.label)).toBe(false)
  expect(rects.bar.left).toBeGreaterThanOrEqual(0)
  expect(rects.bar.right).toBeLessThanOrEqual(rects.vw)
  await page.keyboard.press('ControlOrMeta+a')
  await frame.locator('#v').evaluate((el) => {
    const dt = new DataTransfer()
    dt.setData('text/html', '<span style="color:#dc2626;font-weight:700;font-family:Arial">5건</span><script>parent.x=1</script>')
    dt.setData('text/plain', '5건')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await expect(frame.locator('#v')).toHaveText('5건')
  await expect(frame.locator('#v b span')).toHaveCSS('color', 'rgb(220, 38, 38)')

  // 문단 끝 글자를 「굵게」, 그리고 Enter — 뒤에 새 문단이 생겨 이어 쓴다.
  await frame.locator('#p').click()
  await page.keyboard.press('End')
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowLeft')
  await frame.getByRole('button', { name: '굵게' }).click()
  await expect(frame.locator('#p b')).toHaveText('요약')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('새 문단')
  await expect(frame.locator('#p + p')).toHaveText('새 문단')

  await page.getByTestId('wiki-html-source-save').click()
  await expect.poll(() => saves.length).toBe(1)
  const saved = saves[0]
  expect(saved).toContain('<h1 id="t"><span style="font-weight: normal">3분기</span> 회고 <i>(최종)</i></h1>')
  expect(saved).toContain('<p id="p">출시 <b>요약</b></p><p>새 문단</p>')
  expect(saved).toContain('<div class="label" id="l">출시</div><div class="v" id="v"><b><span style="color: #dc2626">5건</span></b></div>')
  // 스크립트가 그린 DOM·편집 표지는 원본에 들어가지 않고, 스크립트·스타일은 그대로다.
  expect(saved).toContain('<div id="chart"></div>')
  expect(saved).not.toMatch(/스크립트가 그림<\/span><\/div>|data-wp-|contenteditable|parent\.x/)
  expect(saved).toContain(`document.getElementById('chart').innerHTML='<span id="rt">스크립트가 그림</span>'`)
  expect(saved.startsWith('<!doctype html><html><head><title>회고</title><style>.card{border:1px solid #ccc;padding:8px}</style></head>')).toBe(true)
  // 저장하면 보기로 돌아와 고친 원본이 보인다 — 내용이 바뀌어 스크립트는 다시 멈추고(WP-1290), 켜면 고친 원본이 스크립트까지 돈다.
  await expect(page.frameLocator('[data-testid="wiki-html-frame"]').locator('#t')).toHaveText('3분기 회고 (최종)')
  await turnOnNoteScripts(page)
  await expect(page.frameLocator('[data-testid="wiki-html-frame"]').locator('#rt')).toHaveText('스크립트가 그림')
})

// WP-3478: 폭이 lg(1024px) 경계를 넘으면 셸이 바뀌어 iframe 이 새 창으로 다시 로드된다 — 옮긴 iframe 이 다시 로드되는 것은 브라우저만 안다(@platform).
test('편집 중 창을 휴대폰 폭으로 줄였다 늘려도 고친 글자가 화면에 남고, 그 뒤 고친 것까지 저장된다(WP-3478)', { tag: ['@platform'] }, async ({
  authenticatedPage: page,
}) => {
  const html = '<!doctype html><html><head><title>회고</title></head><body><h1 id="t">3분기 회고</h1><p id="p">출시 요약</p></body></html>'
  const saves = await mockHtmlEditPage(page, html)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/wiki/spaces/1/pages/9')
  await page.getByTestId('wiki-html-mode-edit').click()
  const frame = page.frameLocator('[data-testid="wiki-html-visual-frame"]')

  // 넓은 폭에서 제목을 고치고 새 문단을 만든다. 다른 곳을 눌러 편집을 끝내면 iframe 이 바로 부모에게 보낸다.
  await frame.locator('#t').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' (넓게)')
  await frame.locator('#p').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('새 문단')
  await frame.locator('#t').click()
  await expect(frame.locator('#t')).toHaveAttribute('contenteditable', 'true')

  // 휴대폰 폭 — 다시 뜬 화면에 고친 제목과 새 문단(한 번만)이 남는다.
  await resizeAndAwaitReload(page, frame, { width: 390, height: 844 })
  await expect(frame.locator('#t')).toHaveText('3분기 회고 (넓게)')
  await expect(frame.locator('#p + p')).toHaveText('새 문단')
  await expect(frame.locator('p', { hasText: '새 문단' })).toHaveCount(1)

  // 좁은 폭에서 이어 고친 뒤 넓은 폭으로 되돌려도 둘 다 남는다.
  await frame.locator('#t').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' (좁게)')
  await frame.locator('#p').click()
  await expect(frame.locator('#p')).toHaveAttribute('contenteditable', 'true')
  await resizeAndAwaitReload(page, frame, { width: 1280, height: 800 })
  await expect(frame.locator('#t')).toHaveText('3분기 회고 (넓게) (좁게)')
  await expect(frame.locator('p', { hasText: '새 문단' })).toHaveCount(1)

  // 고른 요소도 남는다 — 칩과 새 화면의 번호 배지가 함께 있다.
  await page.getByTestId('wiki-html-visual-pick').click()
  await frame.locator('#t').click()
  await expect(page.getByTestId('wiki-html-embed-chip')).toHaveCount(1)
  await resizeAndAwaitReload(page, frame, { width: 390, height: 844 })
  await expect(frame.locator('[data-wp-html-picker-layer]')).toHaveText('1')
  await expect(page.getByTestId('wiki-html-embed-chip')).toContainText('제목')
  await resizeAndAwaitReload(page, frame, { width: 1280, height: 800 })
  await expect(frame.locator('[data-wp-html-picker-layer]')).toHaveText('1')

  await page.getByTestId('wiki-html-source-save').click()
  await expect.poll(() => saves.length).toBe(1)
  expect(saves[0]).toContain('<h1 id="t">3분기 회고 (넓게) (좁게)</h1>')
  expect(saves[0]).toContain('<p id="p">출시 요약</p><p>새 문단</p>')
  expect(saves[0]).not.toContain('data-wp-')
})

// WP-3593: 저장 요청이 도는 동안의 입력은 저장에 담기지 않고 편집이 닫히며 사라진다 — inert 가 실제 마우스·키를 막는지는 브라우저만 안다(@input).
test('저장하는 동안에는 보이는 화면에 쳐도 바뀌지 않고, 저장이 끝나면 편집이 닫힌다', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
  const html = '<!doctype html><html><head><title>회고</title></head><body><h1 id="t">3분기 회고</h1><p id="p">출시 요약</p></body></html>'
  // 저장 응답은 테스트가 풀 때까지 붙잡는다.
  const held = gate()
  const saves = await mockHtmlEditPage(page, html, held.p)
  await page.goto('/wiki/spaces/1/pages/9')
  await page.getByTestId('wiki-html-mode-edit').click()
  const frame = page.frameLocator('[data-testid="wiki-html-visual-frame"]')
  await frame.locator('#t').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' (고침)')
  // inert 인 곳은 locator.click 이 누를 수 없다고 기다리므로, 저장 전에 자리를 재 두고 마우스로 누른다.
  const textBox = (await frame.locator('#p').boundingBox())!
  const aiBox = (await page.getByTestId('wiki-html-visual-ai').boundingBox())!

  await page.getByTestId('wiki-html-source-save').click()
  await expect.poll(() => saves.length).toBe(1)
  await expect(page.getByTestId('wiki-html-source-save')).toHaveText('저장 중…')

  await page.mouse.click(textBox.x + textBox.width - 2, textBox.y + textBox.height / 2)
  await page.keyboard.type('뒤에 친 글자')
  await expect(frame.locator('#p')).toHaveText('출시 요약')
  await expect(frame.locator('#p')).not.toHaveAttribute('contenteditable', 'true')
  await page.mouse.click(aiBox.x + aiBox.width / 2, aiBox.y + aiBox.height / 2)
  await expect(page.getByTestId('wiki-html-embed-ai-input')).toHaveCount(0)

  held.release()
  await expect(page.getByTestId('wiki-html-source-save')).toHaveCount(0)
  await expect(page.getByTestId('wiki-html-frame')).toBeVisible()
  expect(saves).toHaveLength(1)
  expect(saves[0]).toContain('<h1 id="t">3분기 회고 (고침)</h1>')
  expect(saves[0]).not.toContain('뒤에 친 글자')
})

// WP-3593: 저장이 실패해 편집을 이어 갈 때 — 초점이 iframe 창에만 돌아오고 고치던 글의 커서가 없으면 타자가 사라진다. 창·요소 초점은 브라우저만 안다(@input).
test('초점을 편집 화면에 둔 채 저장이 실패하면, 누르지 않고 이어 친 글자가 화면에 들어간다', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
  const html = '<!doctype html><html><head><title>회고</title></head><body><h1 id="t">3분기 회고</h1></body></html>'
  const held = gate()
  await mockHtmlEditPage(page, html, held.p)
  let puts = 0
  await page.route((u) => u.pathname === '/api/v1/wiki/pages/9/html', async (r) => {
    puts += 1
    await held.p
    await r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"저장 실패"}' })
  })
  await page.goto('/wiki/spaces/1/pages/9')
  await page.getByTestId('wiki-html-mode-edit').click()
  const frame = page.frameLocator('[data-testid="wiki-html-visual-frame"]')
  await frame.locator('#t').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' 가')

  // 단추를 눌러도 초점이 옮겨 가지 않는 브라우저(Safari)처럼 — 이벤트만 보내 초점을 편집 화면에 둔다.
  await page.getByTestId('wiki-html-source-save').dispatchEvent('click')
  await expect.poll(() => puts).toBe(1)
  held.release()
  await expect(page.getByTestId('wiki-html-source-save')).toHaveText('저장')
  await expect(frame.locator('#t')).toBeFocused()
  await page.keyboard.type('나')
  await expect(frame.locator('#t')).toHaveText('3분기 회고 가나')
})

// WP-3454: 본문 iframe 안 `#` 이동은 브라우저 뒤로 가기 기록에 칸을 쌓는다 — ‹ 가 그 칸만 되돌리면 노트에 남는다.
// 두 번 연달아 눌러도 첫 이동이 끝나기 전이라 같은 목록 항목으로 간다(그 앞의 앱 모음으로 가지 않는다).
test('360px — 목차 링크를 두 번 누른 뒤 ‹ 를 연달아 눌러도 한 번에 노트 목록으로 돌아간다', { tag: '@platform' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 })
  const html =
    '<!doctype html><html><body><p><a id="a1" href="#s1">1장</a> <a id="a2" href="#s2">2장</a></p><h2 id="s1">1장 제목</h2><div style="height:1500px"></div><h2 id="s2">2장 제목</h2><div style="height:1500px"></div></body></html>'
  await page.route('**/api/v1/wiki/spaces', (r) => r.fulfill(json([wikiSpace({ id: 1, name: '팀 노트', role: 'OWNER' })])))
  await page.route('**/api/v1/wiki/spaces/1/pages', (r) => r.fulfill(json([wikiPageSummary({ id: 9, title: '목차 문서', kind: 'HTML' })])))
  await page.route((u) => u.pathname === '/api/v1/wiki/pages/9', (r) => r.fulfill(json(wikiHtmlPageDetail({ id: 9, title: '목차 문서', html }))))
  await page.route('**/api/v1/wiki/pages/9/html-lock', (r) => r.fulfill(json(wikiHtmlLock())))

  // 앱의 다른 화면(앱 모음)에서 노트 목록에 들어간다 — 목록 앞에도 앱 기록이 있어야 한 칸 더 가는지 드러난다.
  await page.goto('/')
  await page.getByTestId('mobile-tab-apps').click()
  await page.getByRole('button', { name: '노트', exact: true }).click()
  const row = page.getByTestId('wiki-tree-open-9')
  await expect(row).toBeVisible()
  const list = { url: page.url(), key: await historyKey(page) }
  // 키를 못 읽으면 뒤의 「같은 항목」 단언이 undefined 끼리 통과한다.
  expect(list.key).toBeTruthy()

  await row.click()
  const frame = page.frameLocator('[data-testid="wiki-html-frame"]')
  for (const n of [1, 2]) {
    await frame.locator(`#a${n}`).click()
    await expect.poll(() => retryOnNavigation(() => frame.locator('body').evaluate(() => location.hash))).toBe(`#s${n}`)
  }

  // 한 번의 evaluate 안에서 두 번 눌러, 첫 이동이 끝나기 전의 두 번째 누름을 만든다.
  await page.getByTestId('mobile-back').evaluate((el: HTMLElement) => {
    el.click()
    el.click()
  })
  await expect(page.getByTestId('wiki-html-frame')).toHaveCount(0)
  await expect(page).toHaveURL(list.url)
  await expect.poll(() => historyKey(page)).toBe(list.key)
})

test('「수정 잠금」 스위치를 키보드로 켜고 꺼도 저장 중과 저장 뒤에 초점이 스위치에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  let locked = false
  let held = gate()
  const detail = () =>
    wikiHtmlPageDetail({ id: 9, ...(locked ? { editLockedBy: 1, editLockedAt: '2026-12-20T03:00:00Z', editLockedByName: '테스트 사용자' } : {}) })
  await page.route('**/api/v1/wiki/spaces', (r) => r.fulfill(json([wikiSpace({ id: 1, name: '팀 노트', role: 'OWNER' })])))
  await page.route('**/api/v1/wiki/spaces/1/pages', (r) => r.fulfill(json([wikiPageSummary({ id: 9, title: detail().title, kind: 'HTML' })])))
  await page.route('**/api/v1/wiki/pages/9?*', (r) => r.fulfill(json(detail())))
  await page.route('**/api/v1/wiki/pages/9/html-lock', (r) => r.fulfill(json(wikiHtmlLock())))
  // 응답을 붙잡아 저장 중의 초점도 본다.
  await page.route('**/api/v1/wiki/pages/9/edit-lock', async (r) => {
    await held.p
    locked = (r.request().postDataJSON() as { locked: boolean }).locked
    await r.fulfill(json(detail()))
  })
  await page.goto('/wiki/spaces/1/pages/9')

  const toggle = page.getByTestId('wiki-html-edit-lock-toggle')
  await toggle.focus()
  for (const checked of ['true', 'false']) {
    held = gate()
    await page.keyboard.press('Enter')
    await expect(toggle).toHaveAttribute('aria-busy', 'true')
    await expect(toggle).toBeFocused()
    held.release()
    await expect(toggle).toHaveAttribute('aria-checked', checked)
    await expect(toggle).not.toHaveAttribute('aria-busy')
    await expect(toggle).toBeFocused()
  }
})
