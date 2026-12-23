// 슬래시 메뉴가 편집 영역(role=textbox)에 다는 aria 속성(WP-3256) — 메뉴가 편집기 밖(body)에 뜨고 포커스는 편집 영역에 남아,
// 속성이 없으면 스크린리더가 고른 항목을 읽지 못한다. 실제 편집기 + 실제 ReactRenderer 로 본다
// (wikiSlashSuggestion.test.ts 는 ReactRenderer 를 가짜로 바꾸므로 따로 둔다).
import { wikiSchemaExtensions } from '@smart-workplace/wiki-editor-schema'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { EditorContent, useEditor } from '@tiptap/react'
import { describe, expect, it, vi } from 'vitest'

import { editorOf } from '@/test/kits/richEditor'
import { settleAbsence } from '@/test/nextFrames'

import { createWikiSlashExtension } from './wikiSlashSuggestion'

const ATTRS = ['aria-haspopup', 'aria-controls', 'aria-activedescendant']

async function setup() {
  const onAction = vi.fn()
  const slash = createWikiSlashExtension({
    canEditRef: { current: true },
    onActionRef: { current: onAction },
    onImageInsertRef: { current: () => {} },
  })
  function Harness() {
    const editor = useEditor({
      extensions: [...wikiSchemaExtensions(), slash],
      editorProps: { attributes: { role: 'textbox', 'aria-multiline': 'true' } },
    })
    return <EditorContent editor={editor} />
  }
  render(<Harness />)
  const el = await screen.findByRole('textbox')
  const editor = editorOf(el)
  act(() => el.focus())

  // 제안 플러그인은 items 를 비동기로 받으므로, 입력·키 뒤 마이크로태스크와 effect 를 흘려보낸다.
  const flush = () => settleAbsence(0)
  const type = async (text: string) => {
    act(() => {
      editor.commands.insertContent(text)
    })
    await flush()
  }
  const key = async (k: string) => {
    act(() => {
      fireEvent.keyDown(el, { key: k })
    })
    await flush()
  }
  return { editor, el, onAction, type, key, flush }
}

const listbox = () => document.querySelector('[role="listbox"]')
const options = () => Array.from(document.querySelectorAll('[role="option"]'))
const attrsOf = (el: Element) => ATTRS.map((name) => el.getAttribute(name))
const active = (el: Element) => document.getElementById(el.getAttribute('aria-activedescendant') ?? '')
const expectClosed = (el: Element) => expect(attrsOf(el)).toEqual([null, null, null])

/** 「/」를 치고 목록과 첫 항목 알림까지 기다린다. */
async function openMenu(t: Awaited<ReturnType<typeof setup>>, text = '/') {
  await t.type(text)
  await vi.waitFor(() => {
    expect(listbox()).not.toBeNull()
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)
  })
}

describe('슬래시 메뉴의 편집 영역 aria 속성 (WP-3256)', () => {
  it('닫혀 있으면 aria-haspopup·aria-controls·aria-activedescendant 가 없다', async () => {
    const { el, type } = await setup()
    await type('본문')
    expectClosed(el)
  })

  it('/ 로 열면 haspopup=listbox, controls=listbox.id, activedescendant=첫 option.id, aria-expanded 없음', async () => {
    const t = await setup()
    await openMenu(t)
    expect(t.el).toHaveAttribute('aria-haspopup', 'listbox')
    expect(t.el).toHaveAttribute('aria-controls', listbox()!.id)
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)
    expect(t.el).not.toHaveAttribute('aria-expanded')
  })

  it('ArrowDown 이면 activedescendant 가 aria-selected=true 인 둘째 option.id, 포커스는 그대로 편집 영역', async () => {
    const t = await setup()
    await openMenu(t)
    await t.key('ArrowDown')
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[1].id)
    expect(options()[1]).toHaveAttribute('aria-selected', 'true')
    expect(document.activeElement).toBe(t.el)
  })

  it('맞는 명령이 없으면 activedescendant 만 빠지고 controls 는 남는다', async () => {
    const t = await setup()
    await openMenu(t)
    await t.type('zzz')
    await vi.waitFor(() => expect(options()).toHaveLength(0))
    expect(t.el).not.toHaveAttribute('aria-activedescendant')
    expect(t.el).toHaveAttribute('aria-controls', listbox()!.id)
    expect(t.el).toHaveAttribute('aria-haspopup', 'listbox')
  })

  it('표를 고르면 haspopup=grid 이고 3 × 3 칸을 가리키고, Escape 면 listbox 로 돌아온다', async () => {
    const t = await setup()
    await openMenu(t)
    await t.key('Enter')
    expect(t.el).toHaveAttribute('aria-haspopup', 'grid')
    expect(t.el.getAttribute('aria-controls')).toBe(document.querySelector('[role="grid"]')!.id)
    expect(active(t.el)).toHaveAttribute('aria-label', '3 × 3')

    await t.key('Escape')
    expect(t.el).toHaveAttribute('aria-haspopup', 'listbox')
    expect(t.el).toHaveAttribute('aria-controls', listbox()!.id)
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)
  })

  it('Escape 로 닫으면 셋 다 빠지고, 그 뒤 글자를 더 치고 ArrowDown 을 눌러도 되살아나지 않는다', async () => {
    const t = await setup()
    await openMenu(t)
    await t.key('Escape')
    expectClosed(t.el)
    // 활성 항목이 「표」에서 「인용」으로 바뀌는 입력 — 숨은 메뉴의 알림이 속성을 되살리지 않아야 한다.
    await t.type('인용')
    await vi.waitFor(() => expect(options()).toHaveLength(1))
    await t.flush()
    expectClosed(t.el)
    await t.key('ArrowDown')
    expectClosed(t.el)
  })

  it('Escape 로 닫은 뒤 Enter 는 명령을 실행하지 않는다', async () => {
    const t = await setup()
    await openMenu(t, '/이어쓰기')
    await t.key('Escape')
    await t.key('Enter')
    expect(t.onAction).not.toHaveBeenCalled()
    expect(t.editor.getText()).toContain('/이어쓰기')
  })

  it('바깥을 눌러 닫혀도 셋 다 빠지고, Enter 는 명령을 실행하지 않는다', async () => {
    const t = await setup()
    await openMenu(t, '/이어쓰기')
    act(() => {
      fireEvent.mouseDown(document.body)
    })
    expectClosed(t.el)
    await t.key('Enter')
    expect(t.onAction).not.toHaveBeenCalled()
    expect(t.editor.getText()).toContain('/이어쓰기')
  })

  it('메뉴가 열린 채 읽기 전용이 되면 셋 다 빠지고 메뉴가 숨는다', async () => {
    const t = await setup()
    await openMenu(t)
    // tippy 는 숨김 전환을 상자의 data-state 로 남긴다(jsdom 은 전환 종료가 없어 DOM 에서 떼지는 않는다).
    const box = listbox()!.closest('[data-tippy-root]')!.firstElementChild!
    expect(box).toHaveAttribute('data-state', 'visible')
    act(() => {
      t.editor.setEditable(false)
    })
    await t.flush()
    expectClosed(t.el)
    expect(box).toHaveAttribute('data-state', 'hidden')
  })

  it('명령을 고르면 셋 다 빠진다', async () => {
    const t = await setup()
    await openMenu(t, '/인용')
    await t.key('Enter')
    expect(t.editor.isActive('blockquote')).toBe(true)
    await vi.waitFor(() => expectClosed(t.el))
  })

  it('팝업 조상에 role=tooltip 이 없고 document.body 에 aria-expanded 가 없다', async () => {
    const t = await setup()
    await openMenu(t)
    expect(listbox()!.closest('[role="tooltip"]')).toBeNull()
    expect(document.body).not.toHaveAttribute('aria-expanded')
  })
})
