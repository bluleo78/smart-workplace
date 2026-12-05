// @vitest-environment jsdom
import { wikiSchemaExtensions } from '@smart-workplace/wiki-editor-schema'
import { cleanup, render, screen, within } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { WikiSlashMenu } from './WikiSlashMenu'
import { applyBlockCommand, createWikiSlashExtension, filterSlashItems } from './wikiSlashSuggestion'

// 슬래시 메뉴 항목 거르기 — 공유 링크 화면(WP-579)은 AI 항목 없이 서식·삽입만.
describe('filterSlashItems', () => {
  const keys = (q: string, opts: { inTable: boolean; aiEnabled: boolean }) => filterSlashItems(q, opts).map((i) => i.key)

  it('AI 를 쓸 수 있으면 AI 항목이 함께 있다', () => {
    expect(keys('', { inTable: false, aiEnabled: true })).toEqual(expect.arrayContaining(['table', 'heading1', 'draft', 'continue']))
  })
  it('공유 화면(AI 못 씀)이면 AI 항목만 빠진다', () => {
    const k = keys('', { inTable: false, aiEnabled: false })
    expect(k).toEqual(expect.arrayContaining(['table', 'image', 'heading1', 'horizontalRule']))
    expect(k).not.toContain('draft')
    expect(k).not.toContain('continue')
    // 입력으로 찾아도 AI 호출 항목은 나오지 않는다(삽입 항목 「AI 지시」(WP-1482)는 LLM 을 거치지 않아 남는다).
    expect(keys('AI', { inTable: false, aiEnabled: false })).toEqual(['aiInstruction'])
  })
  it('표 안에서는 표 항목을 뺀다', () => {
    expect(keys('', { inTable: true, aiEnabled: true })).not.toContain('table')
  })
  it('HTML 파일 넣기(WP-1241)는 표 밖에서만 보이고 「HTML」로 찾힌다', () => {
    expect(keys('', { inTable: false, aiEnabled: true })).toContain('htmlImport')
    expect(keys('', { inTable: true, aiEnabled: true })).not.toContain('htmlImport')
    expect(keys('HTML 파일', { inTable: false, aiEnabled: false })).toEqual(['htmlImport'])
    expect(keys('html', { inTable: false, aiEnabled: false })).toEqual(['htmlEmbed', 'htmlImport'])
  })
  it('파일(WP-1545)은 이미지 바로 다음에 있고 표 안에서도 보인다(링크라 표 셀에 들어간다)', () => {
    const k = keys('', { inTable: false, aiEnabled: false })
    expect(k.indexOf('file')).toBe(k.indexOf('image') + 1)
    expect(keys('', { inTable: true, aiEnabled: false })).toContain('file')
    expect(keys('파일', { inTable: false, aiEnabled: false })).toEqual(['file', 'htmlImport'])
    expect(filterSlashItems('', { inTable: false, aiEnabled: false }).find((i) => i.key === 'file')).toMatchObject({ label: '파일', kind: 'insert' })
  })
  it('상자(WP-1303)는 파일 다음·HTML 블록 앞에 있고 표 안에서는 빠진다', () => {
    const k = keys('', { inTable: false, aiEnabled: false })
    expect(k.slice(0, 6)).toEqual(['table', 'image', 'file', 'box', 'aiInstruction', 'htmlEmbed'])
    expect(keys('', { inTable: true, aiEnabled: false })).not.toContain('box')
    expect(keys('상자', { inTable: false, aiEnabled: false })).toEqual(['box'])
  })
  it('AI 지시(WP-1482)는 상자 바로 다음에 있고 표 안에서는 빠지며 AI 꺼짐이어도 보인다', () => {
    for (const aiEnabled of [true, false]) {
      const k = keys('', { inTable: false, aiEnabled })
      expect(k.indexOf('aiInstruction')).toBe(k.indexOf('box') + 1)
      expect(keys('지시', { inTable: false, aiEnabled })).toEqual(['aiInstruction'])
    }
    expect(keys('', { inTable: true, aiEnabled: true })).not.toContain('aiInstruction')
    expect(filterSlashItems('', { inTable: false, aiEnabled: true }).find((i) => i.key === 'aiInstruction')).toMatchObject({
      label: 'AI 지시',
      kind: 'insert',
    })
  })
})

// 체크리스트(WP-1546) — 「/」 메뉴 블록 항목. 번호 목록 다음에 있고, 고르면 지금 문단이 체크리스트가 된다.
describe('체크리스트 슬래시 항목 (WP-1546)', () => {
  it('「체크리스트」 항목이 번호 목록 바로 다음에 블록 항목으로 있고 「체크」로 찾힌다', () => {
    const items = filterSlashItems('', { inTable: false, aiEnabled: false })
    const k = items.map((i) => i.key)
    expect(k.indexOf('taskList')).toBe(k.indexOf('orderedList') + 1)
    expect(items.find((i) => i.key === 'taskList')).toMatchObject({ label: '체크리스트', kind: 'block' })
    expect(filterSlashItems('체크', { inTable: false, aiEnabled: false }).map((i) => i.key)).toEqual(['taskList'])
  })

  it('표 안에서는 체크리스트 항목을 뺀다(셀에 넣으면 표 전체가 HTML 표로 저장된다)', () => {
    expect(filterSlashItems('', { inTable: true, aiEnabled: true }).map((i) => i.key)).not.toContain('taskList')
  })

  it('고르면 지금 문단이 체크 안 된 체크리스트 항목이 된다', () => {
    const editor = new Editor({ extensions: wikiSchemaExtensions(), content: '<p>할 일</p>' })
    editor.commands.setTextSelection(2)
    applyBlockCommand(editor.chain(), 'taskList')
    const json = editor.getJSON()
    expect(json.content?.[0]).toMatchObject({
      type: 'taskList',
      content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '할 일' }] }] }],
    })
    editor.destroy()
  })
})

// 「/」 메뉴의 서식 그룹(#687) — 블록 타입 6종이 「서식」 머리 아래에 놓이고 AI 3종과 다른 그룹이다. 옮기기 전엔 wiki-ai E2E 가 지켰다.
describe('슬래시 메뉴 서식 그룹 (#687)', () => {
  // node 프로젝트의 jsdom 파일은 RTL 자동 정리가 없어 직접 비운다.
  afterEach(() => cleanup())
  const BLOCK_KEYS = ['heading1', 'heading2', 'bulletList', 'orderedList', 'blockquote', 'horizontalRule']

  it('빈 검색어면 블록 6종이 block 종류로 있고 AI 항목(continue)은 block 이 아니다', () => {
    const items = filterSlashItems('', { inTable: false, aiEnabled: true })
    for (const key of BLOCK_KEYS) expect(items.find((i) => i.key === key)).toMatchObject({ kind: 'block' })
    expect(items.find((i) => i.key === 'continue')).toMatchObject({ kind: 'ai' })
  })

  it('메뉴에 블록 6종이 「서식」 그룹으로, AI 항목은 다른 그룹으로 그려진다', () => {
    const items = filterSlashItems('', { inTable: false, aiEnabled: true })
    render(createElement(WikiSlashMenu, { items, command: () => {} }))
    const blockGroup = screen.getByText('서식', { exact: true }).closest('[role="group"]') as HTMLElement
    for (const key of BLOCK_KEYS) expect(within(blockGroup).queryByTestId(`wiki-slash-option-${key}`)).not.toBeNull()
    // AI 항목은 서식 그룹 밖 — 두 그룹이 섞이지 않는다.
    expect(within(blockGroup).queryByTestId('wiki-slash-option-continue')).toBeNull()
    expect(screen.queryByTestId('wiki-slash-option-continue')).not.toBeNull()
  })

  it('「구분선」으로 찾으면 구분선 항목 하나가 남고, 고르면 지금 자리에 hr 이 생긴다', () => {
    expect(filterSlashItems('구분선', { inTable: false, aiEnabled: true }).map((i) => i.key)).toEqual(['horizontalRule'])
    const editor = new Editor({ extensions: wikiSchemaExtensions(), content: '<p>앞</p>' })
    editor.commands.setTextSelection(2)
    applyBlockCommand(editor.chain(), 'horizontalRule')
    expect(editor.getJSON().content?.some((n) => n.type === 'horizontalRule')).toBe(true)
    editor.destroy()
  })
})

// 슬래시 메뉴 역할 게이트(allow) — VIEWER 는 읽기 전용 에디터라 E2E 에서 '/' 를 쳐도 입력 자체가 안 들어가 게이트가 없어도 통과한다(거짓 통과).
// 그래서 편집 가능한 에디터에 canEditRef 만 바꿔 '/' 를 넣고 메뉴 활성 여부를 직접 본다.
describe('슬래시 메뉴 역할 게이트', () => {
  /** '/' 를 넣은 뒤 슬래시 Suggestion 플러그인이 활성(메뉴 열림 상태)인지 돌려준다. */
  function slashActiveAfterTyping(canEdit: boolean): boolean {
    const noop = { current: () => {} }
    const editor = new Editor({
      extensions: [
        ...wikiSchemaExtensions(),
        createWikiSlashExtension({ canEditRef: { current: canEdit }, onActionRef: noop, onImageInsertRef: noop }),
      ],
      content: '<p></p>',
    })
    editor.commands.focus('end')
    editor.commands.insertContent('/')
    const plugin = editor.state.plugins.find((p) => (p as unknown as { key: string }).key.startsWith('wikiSlashAi'))
    const active = Boolean((plugin?.getState(editor.state) as { active?: boolean } | undefined)?.active)
    editor.destroy()
    return active
  }

  it('편집 가능(OWNER|EDITOR)이면 "/" 로 메뉴가 열린다', () => {
    expect(slashActiveAfterTyping(true)).toBe(true)
  })

  it('편집 불가(VIEWER)면 "/" 를 쳐도 메뉴가 열리지 않는다', () => {
    expect(slashActiveAfterTyping(false)).toBe(false)
  })
})
