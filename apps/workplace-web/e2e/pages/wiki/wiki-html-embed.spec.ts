// 노트 HTML 블록(WP-1242) — ```html-embed 블록의 스크립트가 격리 iframe 안에서 실제로 돌아 캔버스·DOM 을 그리고, iframe 높이가 내용에 맞춰지며,
// 그 스크립트가 앱 쿠키·저장소·부모 화면에 닿지 못하는지. 스크립트 실행·sandbox 격리·postMessage 높이는 jsdom 이 흉내 낼 수 없어 실제 브라우저로 본다(@platform).
// sandbox 속성·srcdoc·메시지 가리기·토글은 src/components/wiki/WikiHtmlEmbedView.test.tsx, 저장 형식 라운드트립은 공용 패키지 테스트가 지킨다.
// 격리 확인은 로그인·동기화 서버가 필요 없는 공개 공유 화면으로 띄운다 — 편집기·판 미리보기와 같은 확장(wikiRenderExtensions)을 쓴다.
// 소스 편집은 실제 편집기(동기화 테스트 서버)에서 단추를 누르고 contentEditable 소스 칸에 쳐 본다(@input — ProseMirror 가 단추 클릭을 가로채지 않는지).
// CDN 은 E2E 네트워크 격리로 닿지 않으므로 인라인 스크립트만 쓴다.
// 막대·소스 편집 개선(WP-1300) — 나란히 놓인 코드·미리보기(@layout), 소스 칸에서의 Esc·Enter·글자 입력과 「다시 올리기」 파일 끌어다 놓기(@input).
// 막대 단추 표시·Esc 상태 판정·소스 바꾸기 범위·5MB 거르기는 WikiHtmlEmbedView.test.tsx 가 지킨다.
// 「✦ AI로 고치기」(WP-1302) — 실제 키 입력이 입력 칸에 머무는지(Enter 보내기·Esc 닫기가 편집기로 새지 않는지)와 적용 뒤 ⌘Z 한 번에 되돌아가는지(@input).
// 요청 본문·결과 비교·취소·칩 판정은 WikiHtmlEmbedView.test.tsx 가 지킨다. AI 스트림은 wiki-ai.spec 과 같이 POST …/ai(correlationId) + /events 보류 응답으로 흉내 낸다.
// 「글자 고치기」(WP-1309) — 블록 화면 위 글자를 눌러 고치고 붙여 넣으면 노드 글자(동기화 서버)에 들어가는지(@input). 배선·충돌은 WikiHtmlEmbedView.test.tsx.
// 노트 끝 블록·모양 영역 밖으로 나가기(WP-1288)는 실제 클릭·키 입력이 숨은 소스 칸·선택을 어떻게 지나는지가 핵심이라 @input 으로 본다(상태 판정은 wikiBlockExit.test.ts).
import type { Locator, Page } from '@playwright/test'

import type { WikiPublicShare } from '../../../src/types/wiki'
import { expect, test } from '../../fixtures/auth.fixture'
import { applyCollabMarkdown, caretAtEnd, caretBeforeChar, collabNsOf } from '../../fixtures/collab'
import { startImeComposition } from '../../fixtures/ime'
import { trackRequests } from '../../fixtures/requests'
import { resizeAndAwaitReload } from '../../fixtures/wait'
import {
  buildWikiAiSse,
  htmlScriptsHash,
  htmlScriptsLowView,
  mockHtmlScriptsCheck,
  mockWikiPageEditor,
  openWikiEditor,
  savedMarkdown,
  turnOnNoteScripts,
} from '../../fixtures/wiki-mock'

const TOKEN = 'wsh_e2eHtmlEmbed1'

/** 블록 통째 선택 표시 — ProseMirror 가 선택된 블록 화면(NodeView 바깥 요소, 블록 요소의 부모)에 붙이는 class. */
const SELECTED = /\bProseMirror-selectednode\b/
const nodeView = (block: Locator) => block.locator('xpath=..')
const API = `/api/v1/public/wiki/shares/${TOKEN}`
const PAGE_ID = 61

// 블록 소스 — 캔버스에 빨간 사각형을 그리고, 600px 높이 상자를 만들고, 앱 쿠키·저장소·부모 화면에 닿아 보고 결과를 글자로 남긴다.
const SOURCE = [
  '<canvas id="c" width="100" height="50"></canvas>',
  '<div id="tall" style="height:600px">높은 상자</div>',
  '<pre id="out"></pre>',
  '<script>',
  'function probe(fn){try{var v=fn();return "ok:"+String(v)}catch(e){return "blocked"}}',
  "var ctx=document.getElementById('c').getContext('2d');ctx.fillStyle='rgb(255,0,0)';ctx.fillRect(0,0,100,50);",
  "var px=ctx.getImageData(10,10,1,1).data;",
  "document.getElementById('out').textContent=[",
  "  'drawn='+px[0]+','+px[1]+','+px[2],",
  "  'cookie='+probe(function(){return document.cookie}),",
  "  'storage='+probe(function(){return localStorage.length}),",
  "  'parent='+probe(function(){return parent.document.title}),",
  "].join('\\n')",
  '</script>',
].join('\n')

const share: WikiPublicShare = {
  workspaceName: '아이에이클라우드',
  rootPageId: PAGE_ID,
  pages: [{ id: PAGE_ID, parentId: null, title: '차트 노트', position: 0 }],
  page: {
    id: PAGE_ID,
    title: '차트 노트',
    markdown: ['앞 문단', '', '```html-embed', SOURCE, '```', '', '뒤 문단'].join('\n'),
    updatedAt: '2026-10-31T01:00:00Z',
  },
}

test.describe('노트 HTML 블록 (WP-1242)', () => {
  test('블록 스크립트가 격리 iframe 안에서 그리고, 높이가 내용에 맞으며, 앱 쿠키·저장소·부모 화면에 닿지 못한다', { tag: '@platform' }, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.route((u) => u.pathname === API, (r) => r.fulfill({ json: share }))
    // 스크립트가 든 블록은 멈춘 채 그려진다(WP-1290) — 공개 공유는 같은 노트 지문으로 끝난 「낮음」 점검이 있어야 스위치를 켤 수 있어,
    // 블록 소스로 화면과 같은 지문을 계산해 점검 응답에 싣는다.
    await mockHtmlScriptsCheck(page, { hash: htmlScriptsHash([SOURCE]), blockCount: 1, view: htmlScriptsLowView })
    await page.goto(`/wiki/share/${TOKEN}`)
    // 앱 출처에 비밀 쿠키·저장값을 둔다 — 블록 스크립트가 읽을 수 있으면 안 된다.
    await page.evaluate(() => {
      document.cookie = 'wp_e2e_secret=1; path=/'
      localStorage.setItem('wp_e2e_secret', '1')
    })

    const view = page.getByTestId('wiki-public-share-page')
    const iframe = view.getByTestId('wiki-html-embed-frame')
    await expect(iframe).toBeVisible()
    const frame = page.frameLocator('[data-testid="wiki-html-embed-frame"]')
    // 멈춘 채로는 sandbox 에 allow-scripts 가 없다 — 본문 위 줄의 스위치를 켜야 블록 스크립트가 돈다.
    await expect(iframe).not.toHaveAttribute('sandbox', /(^|\s)allow-scripts(\s|$)/)
    await turnOnNoteScripts(view)
    await expect(iframe).toHaveAttribute('sandbox', /(^|\s)allow-scripts(\s|$)/)

    // 스크립트가 돌았다 — 캔버스 픽셀이 빨갛고, DOM 에 결과를 썼다.
    const out = frame.locator('#out')
    await expect(out).toContainText('drawn=255,0,0')
    // 불투명 출처라 쿠키·저장소·부모 문서 접근은 막힌다.
    await expect(out).toContainText('cookie=blocked')
    await expect(out).toContainText('storage=blocked')
    await expect(out).toContainText('parent=blocked')
    await expect(frame.locator('#tall')).toHaveText('높은 상자')

    // 높이 — 기본 400px 에서 내용(600px 상자 + 캔버스·결과 글)에 맞춰 늘고, 그보다 크게 부풀지 않는다.
    await expect.poll(async () => (await iframe.boundingBox())?.height ?? 0).toBeGreaterThan(650)
    const box = (await iframe.boundingBox())!
    expect(box.height).toBeLessThan(1000)
    // 폭은 본문 폭을 다 쓴다.
    const bodyBox = (await view.locator('.ProseMirror').boundingBox())!
    expect(box.width).toBeGreaterThan(bodyBox.width * 0.9)

    // 앱 화면은 그대로 — 블록 스크립트가 부모 제목·쿠키를 바꾸지 못했다.
    expect(await page.evaluate(() => document.cookie)).toContain('wp_e2e_secret=1')
    await expect(view.getByText('뒤 문단')).toBeVisible()
    // 보기 전용 화면이라 소스 편집 단추는 없다.
    await expect(view.getByTestId('wiki-html-embed-toggle')).toHaveCount(0)
  })

  test('편집기에서 「소스 편집」을 눌러 소스를 고치면 미리보기가 잠시 뒤 바뀌고 저장된다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const spaceId = 1
    const pageId = 62
    const source = '<p id="v">one</p>'
    await mockWikiPageEditor(page, {
      spaceId,
      pageId,
      title: 'HTML 블록 편집',
      body: ['앞 문단', '', '```html-embed', source, '```'].join('\n'),
      role: 'EDITOR',
    })
    await openWikiEditor(page, { spaceId, pageId })

    const block = page.getByTestId('wiki-html-embed')
    const frame = page.frameLocator('[data-testid="wiki-html-embed-frame"]')
    await expect(frame.locator('#v')).toHaveText('one')
    // 처음엔 소스 칸이 닫혀 있다 — 미리보기만.
    const sourceBox = block.getByTestId('wiki-html-embed-source')
    await expect(sourceBox).toBeHidden()

    const toggle = block.getByTestId('wiki-html-embed-toggle')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(sourceBox).toBeVisible()
    await expect(sourceBox).toHaveText(source)

    // 소스 한 줄 끝에 이어 쓴다 — 「소스 편집」 단추가 캐럿을 소스 끝에 두고 포커스를 준다(toggleSource 계약, WP-1300).
    // 누름·End 로 옮기지 않는다: 키·누름으로 옮긴 DOM 선택은 selectionchange 로 늦게 읽혀 부하에서 입력이 옛 자리에 들어갔다(WP-1636).
    await page.keyboard.insertText('<p id="w">two</p>')
    await expect(sourceBox).toHaveText(`${source}<p id="w">two</p>`)
    // 미리보기는 디바운스 뒤 새 소스로 다시 그린다.
    await expect(frame.locator('#w')).toHaveText('two')
    await expect(frame.locator('#v')).toHaveText('one')
    // 동기화 문서에도 html-embed 펜스로 저장된다.
    await expect.poll(() => savedMarkdown(page, pageId)).toContain(['```html-embed', `${source}<p id="w">two</p>`, '```'].join('\n'))

    // 다시 누르면 소스 칸이 닫히고 미리보기는 남는다 — 커서는 숨은 소스에 남지 않고 블록 통째 선택(테두리)이 된다(WP-1288).
    await toggle.click()
    await expect(sourceBox).toBeHidden()
    await expect(frame.locator('#w')).toHaveText('two')
    await expect(nodeView(block)).toHaveClass(SELECTED)
    // 통째 선택에서 친 글자는 블록을 지우지도, 숨은 소스에 들어가지도 않는다.
    await page.keyboard.insertText('!')
    await expect(sourceBox).toHaveText(`${source}<p id="w">two</p>`)
    // 노트 끝 블록이라도 Enter 로 다음 줄을 만들어 바로 쓴다.
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('다음 줄')
    await expect(page.locator('.ProseMirror > p').last()).toHaveText('다음 줄')
    await expect(nodeView(block)).not.toHaveClass(SELECTED)
    await expect.poll(() => savedMarkdown(page, pageId)).toContain(['```html-embed', `${source}<p id="w">two</p>`, '```', '', '다음 줄'].join('\n'))
  })

  /** HTML 블록 하나로 끝나는 노트를 편집기로 연다. */
  async function openEndingWithEmbed(page: Page, pageId: number) {
    await mockWikiPageEditor(page, {
      spaceId: 1,
      pageId,
      title: '끝 블록',
      body: ['앞 문단', '', '```html-embed', '<p id="v">one</p>', '```'].join('\n'),
      role: 'EDITOR',
    })
    await openWikiEditor(page, { spaceId: 1, pageId })
    await expect(page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#v')).toHaveText('one')
    return page.getByTestId('wiki-html-embed')
  }

  test('노트 끝 HTML 블록 — 블록을 누르면 선택 테두리가 보이고 ↓ 로 다음 줄, ↑ 로 앞 줄에 간다(WP-1288)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const block = await openEndingWithEmbed(page, 63)
    // 닫힌 블록(머리 띠 이름표)을 누르면 숨은 소스에 커서가 들어가지 않고 블록이 선택돼 보인다.
    await block.getByText('HTML 블록', { exact: true }).click()
    await expect(nodeView(block)).toHaveClass(SELECTED)
    await expect(block.getByTestId('wiki-html-embed-source')).toBeHidden()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.insertText('아래로')
    await expect(page.locator('.ProseMirror > p').last()).toHaveText('아래로')
    await expect(nodeView(block)).not.toHaveClass(SELECTED)
    // ↑ 로 블록을 지나 앞 줄로 — 블록 선택을 거쳐 앞 문단 끝으로 간다. 캐럿은 상태에 바로 둔다(Home 의 DOM 선택은 늦게 읽힌다 — caretBeforeChar).
    await caretBeforeChar(page, '아래로', 0)
    await page.keyboard.press('ArrowUp')
    await expect(nodeView(block)).toHaveClass(SELECTED)
    await page.keyboard.press('ArrowUp')
    await page.keyboard.insertText('!')
    await expect(page.locator('.ProseMirror > p').first()).toHaveText('앞 문단!')
    await expect.poll(() => savedMarkdown(page, 63)).toContain(['앞 문단!', '', '```html-embed', '<p id="v">one</p>', '```', '', '아래로'].join('\n'))
  })

  test('미리보기를 누르면 블록이 선택돼 보이고, 미리보기 안 입력칸은 키를 그대로 받는다(WP-1288)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockWikiPageEditor(page, {
      spaceId: 1,
      pageId: 64,
      title: '입력칸 블록',
      body: ['앞 문단', '', '```html-embed', '<input id="q">', '```'].join('\n'),
      role: 'EDITOR',
    })
    await openWikiEditor(page, { spaceId: 1, pageId: 64 })
    const block = page.getByTestId('wiki-html-embed')
    const input = page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#q')
    await input.click()
    await expect(nodeView(block)).toHaveClass(SELECTED)
    // 포커스는 iframe 에 남는다 — 친 글자·Enter 가 편집기(새 줄)로 가지 않고 입력칸에 들어간다.
    await page.keyboard.type('abc')
    await page.keyboard.press('Enter')
    await expect(input).toHaveValue('abc')
    await expect(page.locator('.ProseMirror > p')).toHaveCount(1)
  })

  test('통째 선택된 블록에서 글자를 치면 블록은 그대로 두고 다음 줄에 들어간다(WP-1288)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const block = await openEndingWithEmbed(page, 67)
    await block.getByText('HTML 블록', { exact: true }).click()
    await expect(nodeView(block)).toHaveClass(SELECTED)
    await page.keyboard.type('ab')
    await expect(page.locator('.ProseMirror > p').last()).toHaveText('ab')
    await expect(block).toBeVisible()
    await expect.poll(() => savedMarkdown(page, 67)).toContain(['```html-embed', '<p id="v">one</p>', '```', '', 'ab'].join('\n'))
  })

  test('노트 끝 HTML 블록 — 블록 아래 빈자리를 누르면 그 자리에 다음 줄이 생긴다(WP-1288)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const block = await openEndingWithEmbed(page, 65)
    const box = (await block.boundingBox())!
    await page.mouse.click(box.x + 40, box.y + box.height + 20)
    await page.keyboard.insertText('빈자리')
    await expect(page.locator('.ProseMirror > p').last()).toHaveText('빈자리')
    await expect.poll(() => savedMarkdown(page, 65)).toContain(['```', '', '빈자리'].join('\n'))
  })

  test('노트 끝 모양 영역 — 마지막 줄 ↓ 와 끝 빈 줄 Enter 로 영역 밖 다음 줄로 나간다(WP-1288)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const pageId = 66
    await mockWikiPageEditor(page, {
      spaceId: 1,
      pageId,
      title: '카드 노트',
      body: ['<div class="card" style="padding:8px">', '', '카드 글', '', '</div>'].join('\n'),
      role: 'EDITOR',
    })
    await openWikiEditor(page, { spaceId: 1, pageId })
    const card = page.locator('.ProseMirror [data-wiki-html-box]')
    await expect(card).toContainText('카드 글')

    // 노트 끝 카드의 마지막 줄 끝에서 ↓ → 카드 밖에 새 줄. 캐럿은 상태에 바로 둔다(누름·End 의 DOM 선택은 늦게 읽힌다 — caretAtEnd).
    await caretAtEnd(page, '카드 글')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.insertText('아래 글')
    await expect(page.locator('.ProseMirror > p').last()).toHaveText('아래 글')
    await expect(card).not.toContainText('아래 글')

    // 카드 글 끝에서 Enter → 카드 안 빈 줄, 한 번 더 Enter → 빈 줄을 빼고 카드 밖 다음 줄(이미 있는 「아래 글」 처음)로.
    await caretAtEnd(page, '카드 글')
    await page.keyboard.press('Enter')
    await expect(card.locator('p')).toHaveCount(2)
    await page.keyboard.press('Enter')
    await expect(card.locator('p')).toHaveCount(1)
    await page.keyboard.insertText('밖 ')
    await expect(page.locator('.ProseMirror > p').last()).toHaveText('밖 아래 글')
    await expect.poll(() => savedMarkdown(page, pageId)).toMatch(/카드 글\n\n<\/div>\n\n밖 아래 글/)
  })

  test.describe('막대·소스 편집 개선 (WP-1300)', () => {
    /** 앞 문단 + HTML 블록 + 뒤 문단 노트를 편집기로 연다. */
    async function openWithEmbed(page: Page, pageId: number, source = '<p id="v">one</p>') {
      await mockWikiPageEditor(page, {
        spaceId: 1,
        pageId,
        title: '막대 블록',
        body: ['앞 문단', '', '```html-embed', source, '```', '', '뒤 문단'].join('\n'),
        role: 'EDITOR',
      })
      await openWikiEditor(page, { spaceId: 1, pageId })
      await expect(page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#v')).toHaveText('one')
      return page.getByTestId('wiki-html-embed')
    }

    test('소스 편집에서 코드를 고치면 오른쪽 미리보기가 다시 그려지고, Esc 로 닫으면 블록 선택 → Enter 로 다음 줄에 쓴다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1280, height: 900 })
      const block = await openWithEmbed(page, 71)
      const frame = page.frameLocator('[data-testid="wiki-html-embed-frame"]')
      await block.getByTestId('wiki-html-embed-toggle').click()
      await expect(block.getByTestId('wiki-html-embed-toggle')).toHaveText('완료')
      const code = block.getByTestId('wiki-html-embed-source').locator('code')
      await expect(code).toBeVisible()
      // 색 구분 — 태그·속성 이름·값이 칠해진다(노드 글자는 그대로).
      await expect(code.locator('.wiki-html-tok--attr')).toHaveText('id')
      // 끝에 한 줄 더 — 소스 안 Enter 는 코드 줄바꿈이다(블록 밖으로 나가지 않는다). 「소스 편집」 단추가 캐럿을 소스 끝에 두고 포커스를 준다(toggleSource 계약, WP-1300).
      // 누름·End 로 옮기지 않는다: 키·누름으로 옮긴 DOM 선택은 selectionchange 로 늦게 읽혀 부하에서 Enter·입력이 옛 자리에 들어갔다(WP-1636).
      await page.keyboard.press('Enter')
      await page.keyboard.insertText('<p id="w">two</p>')
      await expect(block.getByTestId('wiki-html-embed-source')).toHaveText('<p id="v">one</p>\n<p id="w">two</p>')
      await expect(block.locator('.wiki-html-embed__gutter')).toHaveText('1\n2')
      await expect(frame.locator('#w')).toHaveText('two')

      // Esc — 소스 칸이 닫히고 블록 통째 선택(테두리) + 키 안내.
      await page.keyboard.press('Escape')
      await expect(block.getByTestId('wiki-html-embed-source')).toBeHidden()
      await expect(nodeView(block)).toHaveClass(SELECTED)
      await expect(block.getByTestId('wiki-html-embed-hint')).toContainText('Enter 다음 줄 · Esc 바깥으로')
      // Enter — 다음 줄(이미 있는 「뒤 문단」 처음)에서 바로 입력.
      await page.keyboard.press('Enter')
      await page.keyboard.insertText('이어서 ')
      await expect(page.locator('.ProseMirror > p').last()).toHaveText('이어서 뒤 문단')
      await expect(nodeView(block)).not.toHaveClass(SELECTED)
      await expect
        .poll(() => savedMarkdown(page, 71))
        .toContain(['```html-embed', '<p id="v">one</p>', '<p id="w">two</p>', '```', '', '이어서 뒤 문단'].join('\n'))
    })

    test('「다시 올리기」에 HTML 파일을 끌어다 놓고 「바꾸기」를 누르면 이 블록 소스만 바뀐다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      const block = await openWithEmbed(page, 72)
      // 이름표를 눌러 블록을 고르면 막대에 다시 올리기가 보인다.
      await block.getByTestId('wiki-html-embed-label').click()
      await expect(nodeView(block)).toHaveClass(SELECTED)
      await block.getByTestId('wiki-html-embed-reupload').click()
      const dialog = page.getByTestId('wiki-html-embed-reupload-dialog')
      await expect(dialog).toBeVisible()
      const next = '<p id="v">new</p>'
      const dataTransfer = await page.evaluateHandle((src) => {
        const dt = new DataTransfer()
        dt.items.add(new File([src], 'chart.html', { type: 'text/html' }))
        return dt
      }, next)
      await dialog.getByTestId('wiki-html-embed-dropzone').dispatchEvent('drop', { dataTransfer })
      await expect(dialog.getByTestId('wiki-html-embed-reupload-text')).toHaveValue(next)
      await dialog.getByTestId('wiki-html-embed-reupload-apply').click()
      await expect(dialog).toBeHidden()
      await expect(page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#v')).toHaveText('new')
      await expect.poll(() => savedMarkdown(page, 72)).toContain(['앞 문단', '', '```html-embed', next, '```', '', '뒤 문단'].join('\n'))
    })

    /** 소스 편집 칸의 코드·미리보기 상자 — 그리기 전에는 null 일 수 있어 그대로 돌려준다(부르는 쪽 poll 이 「아직 아님」으로 본다). */
    const sourceBoxes = async (block: Locator) => ({
      c: await block.getByTestId('wiki-html-embed-code').boundingBox(),
      p: await block.getByTestId('wiki-html-embed-preview').boundingBox(),
    })

    test('소스 편집은 넓은 블록에서 코드 왼쪽·미리보기 오른쪽으로 나란히 놓인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1400, height: 900 })
      const block = await openWithEmbed(page, 73)
      await block.getByTestId('wiki-html-embed-toggle').click()
      await expect(block.getByTestId('wiki-html-embed-code')).toBeVisible()
      await expect.poll(async () => {
        const { c, p } = await sourceBoxes(block)
        if (!c || !p) return false
        // 나란히 — 코드 오른쪽 끝이 미리보기 왼쪽보다 왼쪽이고 위쪽이 같다.
        return c.x + c.width <= p.x && Math.abs(c.y - p.y) < 2
      }).toBe(true)
      const { c: wc, p: wp } = await sourceBoxes(block)
      if (!wc || !wp) throw new Error('코드·미리보기 상자를 잴 수 없다')
      // 둘이 블록 폭을 반씩 나눈다.
      expect(Math.abs(wc.width - wp.width)).toBeLessThan(4)
      // 줄 번호 칸과 소스가 같은 줄 높이 — 높이가 같아야 줄 번호가 줄과 맞는다(pre 의 본문 줄 높이가 code 줄을 벌리던 것).
      const gutterBox = (await block.locator('.wiki-html-embed__gutter').boundingBox())!
      const preBox = (await block.getByTestId('wiki-html-embed-source').boundingBox())!
      expect(Math.abs(gutterBox.height - preBox.height)).toBeLessThan(2)
    })

    // 좁은 화면(블록 폭 640px 아래)은 처음부터 그 폭으로 연다 — 넓은 화면에서 연 뒤 줄이면 모바일 셸이 편집기를 다시 띄우는 사이에
    // 소스 칸을 다시 열고 닫는 경합이 생겨, 부하가 큰 push 게이트에서 소스 칸이 닫힌 채 끝나곤 했다(WP-1321·WP-1331 게이트).
    test('소스 편집은 좁은 블록에서 코드 아래에 미리보기가 놓이고 긴 줄은 접지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 560, height: 900 })
      const block = await openWithEmbed(page, 74)
      await block.getByTestId('wiki-html-embed-toggle').click()
      await expect(block.getByTestId('wiki-html-embed-code')).toBeVisible()
      await expect.poll(async () => {
        const { c, p } = await sourceBoxes(block)
        if (!c || !p) return false
        return p.y >= c.y + c.height && Math.abs(c.x - p.x) < 2
      }).toBe(true)
      // 긴 줄은 접지 않고 코드 칸 안에서 가로로 스크롤한다 — 줄 번호와 줄이 어긋나지 않게.
      const pre = block.getByTestId('wiki-html-embed-source')
      expect(await pre.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('pre')
    })
  })

  // WP-1301 요소 고르기 — iframe 안 고르기 스크립트가 실제 마우스·키를 받는지(@input). 메시지 검증·칩 배선은 WikiHtmlEmbedView.test.tsx.
  test('「고르기」로 블록 안 요소를 눌러 고르고, Shift 로 더하고, Esc 로 풀고 끄며, 고르는 중에는 링크가 움직이지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const spaceId = 1
    const pageId = 64
    const source = [
      '<h1 id="title" style="margin:8px">3분기 회고</h1>',
      '<div id="card" style="border:1px solid #ccc;border-radius:8px;padding:8px;margin:8px"><span>출시</span> <b>4건</b></div>',
      '<p style="margin:8px"><a id="go" href="https://example.com/away">자세히</a></p>',
      '<svg width="120" height="40" style="margin:8px"><rect id="bar" x="0" y="0" width="60" height="40" fill="#6366f1"></rect></svg>',
    ].join('')
    await mockWikiPageEditor(page, { spaceId, pageId, title: '고르기', body: ['앞 문단', '', '```html-embed', source, '```', '', '뒤 문단'].join('\n'), role: 'EDITOR' })
    await openWikiEditor(page, { spaceId, pageId })

    const block = page.getByTestId('wiki-html-embed')
    const frame = page.frameLocator('[data-testid="wiki-html-embed-frame"]')
    const chips = block.getByTestId('wiki-html-embed-chip')
    await expect(frame.locator('#title')).toHaveText('3분기 회고')
    const pick = block.getByTestId('wiki-html-embed-pick')
    await pick.click()
    await expect(pick).toHaveAttribute('aria-pressed', 'true')
    await expect(block.getByTestId('wiki-html-embed-picks')).toContainText('누르면 고릅니다')

    // 올리면 점선 + 이름표.
    await frame.locator('#card').hover()
    await expect(frame.locator('[data-wp-html-picker-layer]')).toContainText('카드 · 출시')
    // 누르면 번호 1, Shift+클릭으로 2.
    await frame.locator('#title').click()
    await expect(chips).toHaveText(['1제목 · 3분기 회고'])
    await frame.locator('#card').click({ modifiers: ['Shift'] })
    await frame.locator('#bar').click({ modifiers: ['Shift'] })
    await expect(chips).toHaveText(['1제목 · 3분기 회고', '2카드 · 출시 4건', '3차트 요소'])
    await expect(frame.locator('[data-wp-html-picker-layer] > div')).toHaveCount(3)

    // 고르는 중 링크를 눌러도 이동하지 않고 그 링크가 골라진다(그냥 클릭은 하나로 바꾼다).
    // 링크는 <base target="_blank"> 로 새 탭(popup)에 열리므로 프레임 주소가 아니라 새 창이 생기지 않았는지 본다.
    let popups = 0
    page.on('popup', () => popups++)
    await frame.locator('#go').click()
    await expect(chips).toHaveText(['1링크 · 자세히'])
    await expect(frame.locator('#go')).toBeVisible()
    expect(page.frames().some((f) => f.url().includes('example.com'))).toBe(false)
    expect(popups).toBe(0)

    // 칩 ✕ 로 빼기.
    await block.getByRole('button', { name: '1번 고른 것 빼기' }).click()
    await expect(chips).toHaveCount(0)

    // Esc — 고른 것이 있으면 풀기만, 없으면 고르기를 끄고 블록을 통째 선택한다.
    await frame.locator('#title').click()
    await expect(chips).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(chips).toHaveCount(0)
    await expect(pick).toHaveAttribute('aria-pressed', 'true')
    await frame.locator('#title').click()
    await page.keyboard.press('Escape')
    await expect(chips).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(pick).toHaveAttribute('aria-pressed', 'false')
    await expect(nodeView(block)).toHaveClass(SELECTED)

    // 꺼진 채 링크는 그대로 링크다 — ⌘/Ctrl+클릭은 고르기를 켜며 그 요소를 고른다.
    await frame.locator('#card').click({ modifiers: ['ControlOrMeta'] })
    await expect(pick).toHaveAttribute('aria-pressed', 'true')
    await expect(chips).toHaveText(['1카드 · 출시 4건'])
  })

  test('「AI로 고치기」 — Esc 는 쓴 글을 남기고 닫으며, Enter 로 보낸 결과를 비교해 적용하면 블록이 바뀌고 ⌘Z 한 번에 돌아간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const pageId = 68
    const source = '<h1 id="t">3분기 회고</h1>'
    const fixed = '<h1 id="t">4분기 회고</h1>'
    await mockWikiPageEditor(page, {
      spaceId: 1,
      pageId,
      title: 'AI 고치기',
      body: ['앞 문단', '', '```html-embed', source, '```', '', '뒤 문단'].join('\n'),
      role: 'EDITOR',
    })
    // POST …/ai 는 correlationId 를 바로 주고, /events 는 그 POST 가 온 뒤에 그 id 로 델타(울타리로 감싼 답)·완료를 흘린다(wiki-ai.spec 과 같은 방식).
    const starts = trackRequests(page, 'POST', '/api/v1/wiki/pages/68/ai')
    let resolveStarted: (id: string) => void = () => {}
    const started = new Promise<string>((resolve) => (resolveStarted = resolve))
    await page.route('**/api/v1/wiki/pages/68/ai', (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      resolveStarted('corr-fix')
      return route.fulfill({ json: { correlationId: 'corr-fix' } })
    })
    await page.route('**/api/v1/events', async (route) =>
      route.fulfill({ status: 200, contentType: 'text/event-stream', body: buildWikiAiSse(['```html\n', fixed, '\n```'], await started) }),
    )
    await openWikiEditor(page, { spaceId: 1, pageId })
    const block = page.getByTestId('wiki-html-embed')
    const main = page.frameLocator('[data-testid="wiki-html-embed-frame"]')
    await expect(main.locator('#t')).toHaveText('3분기 회고')

    // 열면 입력 칸이 포커스를 받는다 — 친 글자는 칸에 들어가고 편집기(블록 다음 줄)로 새지 않는다.
    await block.getByTestId('wiki-html-embed-ai-toggle').click()
    const input = block.getByTestId('wiki-html-embed-ai-input')
    await expect(input).toBeFocused()
    await page.keyboard.type('제목을 4분기로')
    // Shift+Enter 는 칸 안 줄바꿈이다(보내지 않는다).
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('바꿔 줘')
    await expect(input).toHaveValue('제목을 4분기로\n바꿔 줘')
    // Esc — 칸을 닫고 블록 통째 선택으로(한 단계 바깥). 쓴 글은 다시 열면 남아 있다.
    await page.keyboard.press('Escape')
    await expect(block.getByTestId('wiki-html-embed-ai')).toHaveCount(0)
    await expect(nodeView(block)).toHaveClass(SELECTED)
    await expect(page.locator('.ProseMirror > p')).toHaveText(['앞 문단', '뒤 문단'])
    expect(starts.count()).toBe(0)
    await block.getByTestId('wiki-html-embed-ai-toggle').click()
    await expect(input).toHaveValue('제목을 4분기로\n바꿔 줘')
    await expect(input).toBeFocused()

    // Enter 로 보낸다 — 지금 소스·지시가 실리고, 결과의 「바뀐 뒤」 미리보기가 고친 소스를 돌린다(울타리는 벗겨진다).
    await page.keyboard.press('Enter')
    await expect.poll(() => starts.lastBody<{ action: string; selection: string; prompt: string }>()).toEqual({
      action: 'fix_html',
      selection: source,
      prompt: '제목을 4분기로\n바꿔 줘',
    })
    const after = page.frameLocator('[data-testid="wiki-html-embed-ai-after-frame"]')
    await expect(after.locator('#t')).toHaveText('4분기 회고')
    await expect(page.frameLocator('[data-testid="wiki-html-embed-ai-before-frame"]').locator('#t')).toHaveText('3분기 회고')
    // 결과가 떠 있는 동안 블록은 그대로다.
    await expect(main.locator('#t')).toHaveText('3분기 회고')

    await block.getByTestId('wiki-html-embed-ai-apply').click()
    await expect(block.getByTestId('wiki-html-embed-ai')).toHaveCount(0)
    await expect(main.locator('#t')).toHaveText('4분기 회고')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain(['```html-embed', fixed, '```'].join('\n'))
    // 적용 뒤 블록이 통째 선택되고 편집기가 포커스를 가진다 — ⌘Z 한 번에 고치기 전 소스로 돌아간다.
    await expect(nodeView(block)).toHaveClass(SELECTED)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(main.locator('#t')).toHaveText('3분기 회고')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain(['```html-embed', source, '```'].join('\n'))
  })
  test('「글자 고치기」로 블록 안 글자를 눌러 고치고 붙여 넣으면 소스에 들어가 저장되고, 스크립트가 그린 곳은 고쳐지지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const pageId = 69
    const source = '<h1 id="t">3분기 회고</h1><p id="p">요약</p><div id="out"></div><script>document.getElementById("out").innerHTML = "<b id=rt>그림</b>"</script>'
    await mockWikiPageEditor(page, { spaceId: 1, pageId, title: '글자 고치기', body: ['앞 문단', '', '```html-embed', source, '```', '', '뒤 문단'].join('\n'), role: 'EDITOR' })
    await openWikiEditor(page, { spaceId: 1, pageId })
    const block = page.getByTestId('wiki-html-embed')
    const frame = page.frameLocator('[data-testid="wiki-html-embed-frame"]')
    // 스크립트를 켠 채 고친다(WP-1290) — 스크립트가 그린 곳이 고쳐지지 않는지 본다.
    await turnOnNoteScripts(page)
    await expect(frame.locator('#rt')).toHaveText('그림')

    await block.getByTestId('wiki-html-embed-text-edit').click()
    await expect(block.getByTestId('wiki-html-embed-text-edit')).toHaveAttribute('aria-pressed', 'true')
    // 스크립트가 그린 곳은 눌러도 고칠 수 없다.
    await frame.locator('#rt').click()
    await expect(frame.locator('#rt')).not.toHaveAttribute('contenteditable', 'true')
    // 제목을 눌러 끝에 이어 쓴다 — 친 글자는 iframe 에 머물고 편집기(다음 줄)로 새지 않는다.
    await frame.locator('#t').click()
    await page.keyboard.press('End')
    await page.keyboard.type(' 최종')
    await expect(frame.locator('#t')).toHaveText('3분기 회고 최종')
    await expect(page.locator('.ProseMirror > p')).toHaveText(['앞 문단', '뒤 문단'])
    // 문단에 웹에서 복사한 링크를 붙인다.
    await frame.locator('#p').click()
    await page.keyboard.press('End')
    await frame.locator('#p').evaluate((el) => {
      const dt = new DataTransfer()
      dt.setData('text/html', ' <a href="https://example.com/r" style="color:red" onclick="x()">보고서</a>')
      dt.setData('text/plain', ' 보고서')
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    })
    await expect(frame.locator('#p a')).toHaveText('보고서')
    // 완료 — 고친 소스가 노드 글자(동기화)로 저장되고, 블록은 고친 소스로 다시 그려진다. 내용이 바뀌어 스크립트는 다시 멈추고(WP-1290), 켜면 돈다.
    await block.getByTestId('wiki-html-embed-text-edit').click()
    await expect(block.getByTestId('wiki-html-embed-text-edit')).toHaveAttribute('aria-pressed', 'false')
    const fixed = '<h1 id="t">3분기 회고 최종</h1><p id="p">요약 <a href="https://example.com/r"><span style="color: red">보고서</span></a></p><div id="out"></div><script>document.getElementById("out").innerHTML = "<b id=rt>그림</b>"</script>'
    await expect.poll(() => savedMarkdown(page, pageId)).toContain(['```html-embed', fixed, '```'].join('\n'))
    await expect(frame.locator('#t')).toHaveText('3분기 회고 최종')
    await turnOnNoteScripts(page)
    await expect(frame.locator('#rt')).toHaveText('그림')
  })
  // WP-3623 — 포커스를 뗀 편집기에 실제 Backspace 가 닿는지는 브라우저에서만 안다(@input).
  test('블록을 통째 선택한 채 「글자 고치기」를 켜고 글자를 누르기 전에 Backspace 를 쳐도 블록이 남는다(WP-3623)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const pageId = 78
    const source = '<h1 id="t">3분기 회고</h1>'
    await mockWikiPageEditor(page, { spaceId: 1, pageId, title: '글자 고치기 키', body: ['앞 문단', '', '```html-embed', source, '```', '', '뒤 문단'].join('\n'), role: 'EDITOR' })
    await openWikiEditor(page, { spaceId: 1, pageId })
    const block = page.getByTestId('wiki-html-embed')
    await block.hover()
    await block.getByTestId('wiki-html-embed-label').click()
    await expect(nodeView(block)).toHaveClass(SELECTED)
    await expect(page.locator('.ProseMirror')).toBeFocused()
    await block.getByTestId('wiki-html-embed-text-edit').click()
    await expect(block.getByTestId('wiki-html-embed-text-edit')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Backspace')
    // 블록이 그대로라 이어서 글자를 고칠 수 있다.
    const title = page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#t')
    await title.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' 최종')
    await expect(title).toHaveText('3분기 회고 최종')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain('<h1 id="t">3분기 회고 최종</h1>')
  })
  /** 편집기에 포커스를 둔 채(블록 통째 선택) 「글자 고치기」를 켜고 제목 끝에 ` 최종` 을 쳐 저장된 것까지 본다(WP-3641). */
  async function typeInTextEdit(page: Page, pageId: number) {
    const source = '<h1 id="t">3분기 회고</h1>'
    await mockWikiPageEditor(page, { spaceId: 1, pageId, title: '글자 고치기 포커스', body: ['앞 문단', '', '```html-embed', source, '```', '', '뒤 문단'].join('\n'), role: 'EDITOR' })
    await openWikiEditor(page, { spaceId: 1, pageId })
    const block = page.getByTestId('wiki-html-embed')
    const title = page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#t')
    const button = block.getByTestId('wiki-html-embed-text-edit')
    await block.hover()
    await block.getByTestId('wiki-html-embed-label').click()
    await expect(page.locator('.ProseMirror')).toBeFocused()
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await title.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' 최종')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain('<h1 id="t">3분기 회고 최종</h1>')
    return { block, button }
  }
  // WP-3641 — 블록 iframe 이 새로 만들어져 빠진 포커스가 실제로 편집기에 돌아오고 ⌘Z 가 닿는지는 브라우저에서만 안다(@input).
  test('글자를 고치고 「완료」한 뒤 편집기를 누르지 않고 Ctrl+Z 를 누르면 고친 것이 되돌아간다(WP-3641)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const pageId = 79
    const { button } = await typeInTextEdit(page, pageId)
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.ProseMirror')).toBeFocused()
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain('<h1 id="t">3분기 회고</h1>')
  })
  /** 글자를 치는 중에 동료가 같은 블록을 고쳐 글자 고치기가 끝나게 한다(WP-3641). */
  async function endByColleagueWhileTyping(page: Page, pageId: number) {
    const { block, button } = await typeInTextEdit(page, pageId)
    const colleague = '<h1 id="t">3분기 회고 최종</h1><p>동료</p>'
    await applyCollabMarkdown(collabNsOf(page), pageId, { body: ['앞 문단', '', '```html-embed', colleague, '```', '', '뒤 문단'].join('\n'), ai: false })
    await expect(block.getByTestId('wiki-html-embed-source')).toHaveText(colleague)
    // 동료가 고친 줄 모르고 이어 친다 — 이 글자를 넣으려다 글자 고치기가 끝난다.
    await page.keyboard.type('!')
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    return { block, button, colleague }
  }
  test('글자를 치는 중 동료가 고쳐 끝나면 쉬었다 누른 Backspace 도 블록을 지우지 않고, Ctrl+Z 를 누르면 내가 친 것만 되돌아간다(WP-3641)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const pageId = 80
    // 한참 쉰 것을 기다리지 않고 만들려고 가짜 시계를 건다 — 평소처럼 흐르다가 아래에서 앞으로 돌린다.
    await page.clock.install()
    const { block, colleague } = await endByColleagueWhileTyping(page, pageId)
    // 받을 곳이 없다 — 한글 조합도 Backspace 도 블록과 다음 문단에 닿지 않는다.
    const ime = await startImeComposition(page, '한')
    await ime.commit('한')
    await ime.detach()
    await page.clock.fastForward(3000)
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Control+Backspace')
    await expect(page.locator('.ProseMirror')).not.toBeFocused()
    await expect(block).toBeVisible()
    await expect(page.locator('.ProseMirror > p')).toHaveText(['앞 문단', '뒤 문단'])
    await expect.poll(() => savedMarkdown(page, pageId)).toContain(['```html-embed', colleague, '```'].join('\n'))
    // ⌘Z 는 편집기로 돌아와 내가 친 것만 되돌리고 동료 글자는 둔다.
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator('.ProseMirror')).toBeFocused()
    await expect.poll(() => savedMarkdown(page, pageId)).toContain('<h1 id="t">3분기 회고</h1><p>동료</p>')
  })
  test('글자를 치는 중 동료가 고쳐 끝난 뒤 글자 고치기를 다시 켜면 Esc 를 눌러도 편집기가 포커스를 가져가지 않는다(WP-3641)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { button, block } = await endByColleagueWhileTyping(page, 83)
    // 단추는 포커스를 받지 않아 포커스가 아무 데도 없는 채로 켜진다 — 앞 기다림이 남으면 여기서 편집기가 가져간다.
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Backspace')
    await expect(page.locator('.ProseMirror')).not.toBeFocused()
    await expect(block).toBeVisible()
  })
  test('답하지 않는 문서를 「그대로 마치기」로 끝내면 포커스가 돌아오고, 그사이 제목 칸으로 옮겼으면 제목 칸에 남는다(WP-3641)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 켜 두면 블록 문서의 「다 보냈다」 답을 버린다 — 바빠서 답하지 않는 문서와 같다.
    await page.addInitScript(() =>
      window.addEventListener(
        'message',
        (e) => {
          if ((window as { __dropFlushed?: boolean }).__dropFlushed && (e.data as { flushed?: number } | null)?.flushed != null) e.stopImmediatePropagation()
        },
        true,
      ),
    )
    const finishUnanswered = async (pageId: number, beforeFinish?: () => Promise<void>) => {
      const { button } = await typeInTextEdit(page, pageId)
      await page.evaluate(() => {
        ;(window as { __dropFlushed?: boolean }).__dropFlushed = true
      })
      await button.click()
      const finish = page.getByRole('button', { name: '그대로 마치기' })
      await expect(finish).toBeVisible()
      await beforeFinish?.()
      await finish.click()
      await expect(button).toHaveAttribute('aria-pressed', 'false')
    }
    await finishUnanswered(81)
    await expect(page.locator('.ProseMirror')).toBeFocused()

    const titleBox = page.getByRole('textbox', { name: '페이지 제목' })
    await finishUnanswered(82, async () => {
      await titleBox.click()
      await expect(titleBox).toBeFocused()
    })
    await expect(titleBox).toBeFocused()
  })
  // 화면(iframe) 사이를 바로 누르면 창 blur 가 다시 오지 않는다 — jsdom 은 이것을 흉내 낼 뿐이라 실제 클릭으로 본다.
  test('두 블록의 글자 고치기를 켜고 둘째를 고치다 첫 블록을 바로 눌러 고친 뒤 「완료」하면 Ctrl+Z 로 되돌아간다(WP-3641)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const pageId = 84
    const embed = (title: string) => ['```html-embed', `<h1 id="t">${title}</h1>`, '```', '']
    await mockWikiPageEditor(page, { spaceId: 1, pageId, title: '두 블록 글자 고치기', body: ['앞 문단', '', ...embed('첫 블록'), ...embed('둘째 블록'), '뒤 문단'].join('\n'), role: 'EDITOR' })
    await openWikiEditor(page, { spaceId: 1, pageId })
    const blocks = page.getByTestId('wiki-html-embed')
    await expect(blocks).toHaveCount(2)
    for (const i of [0, 1]) await blocks.nth(i).getByTestId('wiki-html-embed-text-edit').click()
    for (const [i, title] of [[1, '둘째 블록'], [0, '첫 블록']] as const) {
      await blocks.nth(i).frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#t').click()
      await page.keyboard.press('End')
      await page.keyboard.type(' 고침')
      await expect.poll(() => savedMarkdown(page, pageId)).toContain(`<h1 id="t">${title} 고침</h1>`)
    }
    const button = blocks.nth(0).getByTestId('wiki-html-embed-text-edit')
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.ProseMirror')).toBeFocused()
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain('<h1 id="t">첫 블록</h1>')
  })
  // WP-3588 — 떠날 때 편집기·노드뷰가 정리되는 순서와, 그때 넣은 글자가 동기화 서버까지 가는지는 브라우저에서만 안다(@platform).
  test('「글자 고치기」로 친 직후 다른 노트로 옮겼다 돌아와도 마지막 글자가 있다(WP-3588)', { tag: ['@platform'] }, async ({ authenticatedPage: page }) => {
    const pageId = 77
    const nextPageId = 78
    const source = '<h1 id="t">3분기 회고</h1>'
    await mockWikiPageEditor(page, { spaceId: 1, pageId, title: '치고 바로 떠나기', body: ['앞 문단', '', '```html-embed', source, '```'].join('\n'), role: 'EDITOR' })
    await mockWikiPageEditor(page, { spaceId: 1, pageId: nextPageId, title: '다음 노트', body: '다음 본문', role: 'EDITOR' })
    await openWikiEditor(page, { spaceId: 1, pageId })
    const block = page.getByTestId('wiki-html-embed')
    const title = page.frameLocator('[data-testid="wiki-html-embed-frame"]').locator('#t')
    await block.getByTestId('wiki-html-embed-text-edit').click()
    await title.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' 처음')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain('<h1 id="t">3분기 회고 처음</h1>')
    // 이어 친 마지막 글자가 화면에 닿은 바로 그때(모으는 300ms 안) 앱 안에서 다음 노트로 옮긴다 — 문서를 새로 고치지 않게 popstate 로.
    // 밖에서 시각을 맞추면 글자가 닿기 전이나 이미 저장된 뒤에 떠날 수 있어, 그 메시지를 받은 자리에서 옮긴다(앱의 듣기가 먼저 돈다).
    await page.evaluate((path) => {
      const leave = (e: MessageEvent) => {
        if (!JSON.stringify(e.data ?? null).includes('처음 마지막')) return
        window.removeEventListener('message', leave)
        window.history.pushState({}, '', path)
        window.dispatchEvent(new PopStateEvent('popstate'))
      }
      window.addEventListener('message', leave)
    }, `/wiki/spaces/1/pages/${nextPageId}`)
    await page.keyboard.type(' 마지막')
    await expect(page.locator('.ProseMirror')).toHaveText('다음 본문')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain('<h1 id="t">3분기 회고 처음 마지막</h1>')
    await page.goBack()
    await expect(title).toHaveText('3분기 회고 처음 마지막')
  })
  // WP-3488: 폭이 lg(1024px) 경계를 넘으면 셸이 바뀌어 블록 iframe 이 새 창으로 다시 로드된다 — 옮긴 iframe 이 다시 로드되는 것은 브라우저만 안다(@platform).
  test('「글자 고치기」 중 창 폭을 줄였다 늘려도 고친 글자가 화면에 남고, 같은 곳을 이어 고친 것까지 저장된다(WP-3488)', { tag: ['@platform'] }, async ({ authenticatedPage: page }) => {
    const pageId = 75
    const source = '<h1 id="t">3분기 회고</h1><p id="p">요약</p>'
    await mockWikiPageEditor(page, { spaceId: 1, pageId, title: '폭 바꾸며 글자 고치기', body: ['앞 문단', '', '```html-embed', source, '```'].join('\n'), role: 'EDITOR' })
    await page.setViewportSize({ width: 1280, height: 800 })
    await openWikiEditor(page, { spaceId: 1, pageId })
    const block = page.getByTestId('wiki-html-embed')
    const frame = page.frameLocator('[data-testid="wiki-html-embed-frame"]')
    const title = frame.locator('#t')
    const typeAtTitleEnd = async (text: string) => {
      await title.click()
      await page.keyboard.press('End')
      await page.keyboard.type(text)
    }

    await block.getByTestId('wiki-html-embed-text-edit').click()
    await typeAtTitleEnd(' (넓게)')
    // 폭을 바꾸기 전에 고친 것이 노트에 들어간 것을 확인한다.
    await expect.poll(() => savedMarkdown(page, pageId)).toContain('<h1 id="t">3분기 회고 (넓게)</h1>')

    await resizeAndAwaitReload(page, frame, { width: 390, height: 800 })
    await expect(title).toHaveText('3분기 회고 (넓게)')
    await typeAtTitleEnd(' (좁게)')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain('<h1 id="t">3분기 회고 (넓게) (좁게)</h1>')

    await resizeAndAwaitReload(page, frame, { width: 1280, height: 800 })
    await expect(title).toHaveText('3분기 회고 (넓게) (좁게)')
    await block.getByTestId('wiki-html-embed-text-edit').click()
    await expect(block.getByTestId('wiki-html-embed-text-edit')).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain('<h1 id="t">3분기 회고 (넓게) (좁게)</h1>')
    expect(await savedMarkdown(page, pageId)).not.toContain('data-wp-')
    await expect(title).toHaveText('3분기 회고 (넓게) (좁게)')
  })
  // 고르기만 켠 블록 — 새 창의 ready 가 load 보다 먼저 와 놓치는 순서는 진짜 브라우저에서만 난다(@platform).
  test('「고르기」만 켠 블록도 창 폭을 줄였다 늘린 뒤 고른 요소와 고르기가 그대로 이어진다(WP-3488)', { tag: ['@platform'] }, async ({ authenticatedPage: page }) => {
    const pageId = 76
    const source = '<h1 id="t">3분기 회고</h1><p id="p">요약</p>'
    await mockWikiPageEditor(page, { spaceId: 1, pageId, title: '폭 바꾸며 고르기', body: ['앞 문단', '', '```html-embed', source, '```'].join('\n'), role: 'EDITOR' })
    await page.setViewportSize({ width: 1280, height: 800 })
    await openWikiEditor(page, { spaceId: 1, pageId })
    const block = page.getByTestId('wiki-html-embed')
    const frame = page.frameLocator('[data-testid="wiki-html-embed-frame"]')
    const chips = block.getByTestId('wiki-html-embed-chip')
    const marks = frame.locator('[data-wp-html-picker-layer] > div')
    await block.getByTestId('wiki-html-embed-pick').click()
    await frame.locator('#t').click()
    await expect(chips).toHaveText(['1제목 · 3분기 회고'])

    await resizeAndAwaitReload(page, frame, { width: 390, height: 800 })
    await expect(marks).toHaveCount(1)
    await expect(chips).toHaveText(['1제목 · 3분기 회고'])
    // 이어서 고르기도 듣는다.
    await frame.locator('#p').click({ modifiers: ['Shift'] })
    await expect(chips).toHaveText(['1제목 · 3분기 회고', '2글 · 요약'])

    await resizeAndAwaitReload(page, frame, { width: 1280, height: 800 })
    await expect(marks).toHaveCount(2)
    await expect(chips).toHaveText(['1제목 · 3분기 회고', '2글 · 요약'])
  })
  // WP-1290 × WP-1309 — 노트 스크립트가 멈춘 채 「글자 고치기」: 실제 브라우저에서 CSP nonce 로 우리 스크립트만 돌고 문서 스크립트는 막히는지(@platform).
  test('스크립트가 멈춘 블록에서도 「글자 고치기」는 우리 스크립트만 돌려 고칠 수 있고, 블록 스크립트는 돌지 않는다', { tag: ['@platform', '@input'] }, async ({ authenticatedPage: page }) => {
    const pageId = 70
    const source = '<h1 id="t">3분기 회고</h1><div id="out"></div><script>document.getElementById("out").innerHTML = "<b id=rt>그림</b>"</script>'
    await mockWikiPageEditor(page, { spaceId: 1, pageId, title: '멈춘 글자 고치기', body: ['앞 문단', '', '```html-embed', source, '```'].join('\n'), role: 'EDITOR' })
    await openWikiEditor(page, { spaceId: 1, pageId })
    const block = page.getByTestId('wiki-html-embed')
    const iframe = block.getByTestId('wiki-html-embed-frame')
    const frame = page.frameLocator('[data-testid="wiki-html-embed-frame"]')
    await expect(page.getByTestId('wiki-html-script-bar')).toHaveAttribute('data-on', 'false')
    await expect(iframe).not.toHaveAttribute('sandbox', /(^|\s)allow-scripts(\s|$)/)

    await block.getByTestId('wiki-html-embed-text-edit').click()
    // 편집 도구 때문에 allow-scripts 로 다시 뜨지만 블록 스크립트는 돌지 않는다(그림 없음) — 「스크립트 멈춤」 표지도 그대로.
    await expect(iframe).toHaveAttribute('sandbox', /(^|\s)allow-scripts(\s|$)/)
    await expect(block.getByTestId('wiki-html-block-badge')).toBeVisible()
    await frame.locator('#t').click()
    await expect(frame.locator('#t')).toHaveAttribute('contenteditable', 'true')
    await expect(frame.locator('#rt')).toHaveCount(0)
    await page.keyboard.press('End')
    await page.keyboard.type(' 최종')
    await block.getByTestId('wiki-html-embed-text-edit').click()
    await expect(block.getByTestId('wiki-html-embed-text-edit')).toHaveAttribute('aria-pressed', 'false')
    // 저장에는 원본 스크립트가 그대로 남는다(띄운 사본에서만 걷었다).
    const fixed = source.replace('3분기 회고', '3분기 회고 최종')
    await expect.poll(() => savedMarkdown(page, pageId)).toContain(['```html-embed', fixed, '```'].join('\n'))
    await expect(iframe).not.toHaveAttribute('sandbox', /(^|\s)allow-scripts(\s|$)/)
  })

  // WP-3504: 허용은 그때 본 소스에 대한 것이다. srcdoc 스크립트가 실제로 한 번이라도 돌았는지는 브라우저만 안다(@platform) —
  // 스크립트가 부모에 보내는 이름을 모아 본다.
  test('스크립트를 켜 둔 블록의 소스가 바뀌면 새 스크립트는 다시 켜기 전까지 한 번도 돌지 않는다(WP-3504)', { tag: ['@platform'] }, async ({ authenticatedPage: page }) => {
    const pageId = 77
    const source = (name: string) => `<h1>제목</h1><script>parent.postMessage({ wpRan: '${name}' }, '*')</script>`
    const body = (name: string) => ['앞 문단', '', '```html-embed', source(name), '```'].join('\n')
    await mockWikiPageEditor(page, { spaceId: 1, pageId, title: '허용한 소스만 실행', body: body('A'), role: 'EDITOR' })
    await openWikiEditor(page, { spaceId: 1, pageId })
    // 문서를 이어 쓰므로 모으는 배열은 테스트마다 새로 둔다.
    await page.evaluate(() => {
      const ran: string[] = []
      ;(window as unknown as { wpRan: string[] }).wpRan = ran
      window.addEventListener('message', (e) => {
        if (typeof e.data?.wpRan === 'string') ran.push(e.data.wpRan)
      })
    })
    const ran = () => page.evaluate(() => (window as unknown as { wpRan: string[] }).wpRan)

    await turnOnNoteScripts(page)
    await expect.poll(ran).toContain('A')

    // 동료가 스크립트를 바꾼다 — 새 소스가 화면에 들어오고 스위치 줄이 꺼진다.
    await applyCollabMarkdown(collabNsOf(page), pageId, { body: body('B'), ai: false })
    await expect(page.getByTestId('wiki-html-embed-frame')).toHaveAttribute('srcdoc', /wpRan: 'B'/)
    await expect(page.getByTestId('wiki-html-script-bar')).toHaveAttribute('data-on', 'false')
    expect(await ran()).not.toContain('B')

    // 다시 켜면 돈다 — 듣기가 살아 있다는 확인이기도 하다.
    await turnOnNoteScripts(page)
    await expect.poll(ran).toContain('B')

    // B 는 다시 켠 뒤의 한 번뿐이어야 한다 — 켜기 전에 돈 것이 있으면 늦게 와도 2번이 된다. 새 iframe 이 끝표를 보낸 뒤에 센다
    // (같은 창의 메시지는 보낸 순서로 오므로, 끝표가 왔으면 그 문서의 스크립트가 보낸 것은 모두 왔다).
    await page
      .frameLocator('[data-testid="wiki-html-embed-frame"]')
      .locator('h1')
      .evaluate(async () => {
        if (document.readyState !== 'complete') await new Promise((done) => window.addEventListener('load', done, { once: true }))
        parent.postMessage({ wpRan: '끝' }, '*')
      })
    await expect.poll(ran).toContain('끝')
    expect((await ran()).filter((name) => name === 'B')).toHaveLength(1)
  })
})
