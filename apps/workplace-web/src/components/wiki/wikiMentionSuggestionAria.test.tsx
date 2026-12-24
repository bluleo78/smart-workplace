// 노트 @ 멘션 후보의 편집 영역 aria 속성·숨긴 뒤 키 처리·선택 유지·스크롤(WP-3294).
// 실제 편집기 + 실제 ReactRenderer 로 본다(wikiSlashSuggestionAria.test.tsx 와 같은 하네스).
import { wikiSchemaExtensions } from '@smart-workplace/wiki-editor-schema'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { EditorContent, useEditor } from '@tiptap/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { editorOf } from '@/test/kits/richEditor'
import { settleAbsence } from '@/test/nextFrames'

import type { WikiEntityCandidate } from '../../hooks/queries/useWikiEntitySearch'
import { createWikiMentionExtension, type WikiMentionContext } from './wikiMentionSuggestion'

const ATTRS = ['aria-haspopup', 'aria-controls', 'aria-activedescendant']

/** 부를 때마다 내용이 같은 새 배열(재조회·공동 편집 갱신을 흉내낸다). */
const candidates = (): WikiEntityCandidate[] => [
  { mtype: 'USER', id: 7, label: '문지기' },
  { mtype: 'PAGE', id: 7, label: '문서' },
  { mtype: 'ISSUE', id: 9, label: '문제' },
]

/** 기본은 「친 검색어의 결과가 이미 있음」. auto:false 면 결과를 채우지 않아 검색 중에 머문다(WP-3314). */
async function setup(initial: WikiEntityCandidate[] = candidates(), { auto = true }: { auto?: boolean } = {}) {
  let query = ''
  const ctx: WikiMentionContext = {
    canEditRef: { current: true },
    resultRef: { current: { query: '', items: [] } },
    onQueryChange: (q) => {
      query = q
      if (auto) ctx.resultRef.current = { query: q, items: initial }
    },
    refresh: { current: () => {} },
  }
  const mention = createWikiMentionExtension(ctx)
  function Harness() {
    const editor = useEditor({
      extensions: [...wikiSchemaExtensions(), mention],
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
  /** 편집기가 키를 삼켰으면(기본 동작을 막았으면) false. */
  const key = async (k: string, init: KeyboardEventInit = {}) => {
    let passed = true
    act(() => {
      passed = fireEvent.keyDown(el, { key: k, ...init })
    })
    await flush()
    return passed
  }
  /** 지금 검색어의 후보가 늦게 도착한 것처럼 채우고 열린 팝업을 갱신한다. */
  const refresh = async (items?: WikiEntityCandidate[]) => {
    if (items) ctx.resultRef.current = { query, items }
    act(() => ctx.refresh.current())
    await flush()
  }
  const mentions = () => {
    const found: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'wikiMention') found.push(`${node.attrs.mtype}-${node.attrs.id}`)
    })
    return found
  }
  return { ctx, editor, el, type, key, flush, refresh, mentions }
}

const listbox = () => document.querySelector('[role="listbox"]')
const options = () => Array.from(document.querySelectorAll('[role="option"]'))
/** jsdom 은 레이아웃이 없어 자리를 흉내낸다 — 후보는 40px 씩 아래로 놓이고 목록의 scrollTop 만큼 올라간다. */
const mockRowLayout = (listHeight: number) =>
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const index = options().indexOf(this)
    return index < 0 ? new DOMRect(0, 0, 100, listHeight) : new DOMRect(0, index * 40 - listbox()!.scrollTop, 100, 40)
  })
const attrsOf = (el: Element) => ATTRS.map((name) => el.getAttribute(name))
const expectClosed = (el: Element) => expect(attrsOf(el)).toEqual([null, null, null])

/** 가로로 movementX 만큼 움직인 mousemove. jsdom 의 MouseEvent 에는 movementX·Y 가 없어 직접 단다. */
function moveMouse(target: Element, movementX: number) {
  const event = new MouseEvent('mousemove', { bubbles: true })
  Object.defineProperties(event, { movementX: { value: movementX }, movementY: { value: 0 } })
  act(() => {
    target.dispatchEvent(event)
  })
}

/** 「@문」을 치고 목록과 첫 후보 알림까지 기다린다. */
async function openMenu(t: Awaited<ReturnType<typeof setup>>) {
  await t.type('@문')
  await vi.waitFor(() => {
    expect(listbox()).not.toBeNull()
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)
  })
}

describe('노트 @ 멘션 후보 (WP-3294)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('열면 haspopup=listbox, controls=listbox.id, activedescendant=첫 option.id, aria-expanded 없음', async () => {
    const t = await setup()
    await openMenu(t)
    expect(t.el).toHaveAttribute('aria-haspopup', 'listbox')
    expect(t.el).toHaveAttribute('aria-controls', listbox()!.id)
    expect(listbox()!.id).not.toBe('')
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)
    expect(t.el).not.toHaveAttribute('aria-expanded')
  })

  it('화살표로 옮기면 activedescendant 가 aria-selected=true 인 후보를 가리키고, 처음에서 위로 가면 마지막이다', async () => {
    const t = await setup()
    await openMenu(t)
    await t.key('ArrowDown')
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[1].id)
    expect(options()[1]).toHaveAttribute('aria-selected', 'true')
    await t.key('ArrowUp')
    await t.key('ArrowUp')
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[2].id)
    expect(document.activeElement).toBe(t.el)
  })

  it.each([
    ['Escape', async (t: Awaited<ReturnType<typeof setup>>) => t.key('Escape')],
    [
      '바깥 클릭',
      async () => {
        act(() => {
          fireEvent.mouseDown(document.body)
        })
      },
    ],
  ])('%s 로 숨기면 속성이 걷히고 Enter 는 멘션 없이 줄만 바꾼다', async (_, hide) => {
    const t = await setup()
    await openMenu(t)
    await hide(t)
    expectClosed(t.el)
    await t.key('Enter')
    expect(t.mentions()).toEqual([])
    expect(t.editor.state.doc.childCount).toBe(2)
  })

  it('숨긴 뒤 글자를 더 치고 후보가 도착해도 속성이 되살아나지 않는다', async () => {
    const t = await setup()
    await openMenu(t)
    await t.key('Escape')
    await t.type('서')
    await t.refresh([{ mtype: 'PAGE', id: 11, label: '문서 2' }])
    expectClosed(t.el)
  })

  it('후보가 없으면 속성이 없고, 후보가 늦게 도착하면 첫 후보를 알린다', async () => {
    const t = await setup([])
    await t.type('@문')
    await vi.waitFor(() => expect(screen.getByTestId('wiki-mention-empty')).toBeInTheDocument())
    expectClosed(t.el)
    await t.refresh(candidates())
    expect(t.el).toHaveAttribute('aria-controls', listbox()!.id)
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)

    await t.refresh([])
    expectClosed(t.el)
  })

  it('내용이 같은 새 배열은 고르던 후보를 지키고, 내용이 바뀌면 첫 후보로 돌아간다', async () => {
    const t = await setup()
    await openMenu(t)
    await t.key('ArrowDown')
    await t.refresh(candidates())
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[1].id)
    expect(options()[1]).toHaveAttribute('aria-selected', 'true')

    await t.refresh(candidates().reverse())
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)
    expect(options()[0]).toHaveAttribute('aria-selected', 'true')
  })

  it('읽기 전용이 되면 속성이 걷힌다', async () => {
    const t = await setup()
    await openMenu(t)
    act(() => {
      t.editor.setEditable(false)
    })
    await t.flush()
    expectClosed(t.el)
  })

  it('팝업 조상에 role=tooltip 이 없고 document.body 에 aria-expanded 가 없다', async () => {
    const t = await setup()
    await openMenu(t)
    expect(listbox()!.closest('[role="tooltip"]')).toBeNull()
    expect(document.body).not.toHaveAttribute('aria-expanded')
  })

  it('화살표로 옮기거나 후보가 바뀌면 고른 후보가 보이게 목록만 스크롤하고, 마우스로 고르면 스크롤하지 않는다', async () => {
    mockRowLayout(40) // 한 행만 보인다
    const t = await setup()
    await openMenu(t)
    moveMouse(options()[1], 3)
    await t.flush()
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[1].id)
    expect(listbox()!.scrollTop).toBe(0)

    await t.key('ArrowDown')
    expect(listbox()!.scrollTop).toBe(80)
    await t.key('ArrowUp')
    expect(listbox()!.scrollTop).toBe(40)

    // 내려간 채 후보가 바뀌면 첫 후보로 돌아간다 — 스크롤이 그대로면 Enter 로 들어갈 후보가 보이지 않는다.
    await t.refresh(candidates().reverse())
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)
    expect(listbox()!.scrollTop).toBe(0)

    // 고르던 후보가 바뀐 목록의 첫 후보가 되어 id 가 그대로여도 따라간다.
    await t.key('ArrowDown')
    expect(listbox()!.scrollTop).toBe(40)
    await t.refresh(candidates().slice(1))
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)
    expect(listbox()!.scrollTop).toBe(0)
  })

  it('휠로 굴려 고른 후보가 가려지면 가장 가까운 보이는 후보를 고르고, 보이면 그대로 둔다', async () => {
    mockRowLayout(80) // 두 행이 보인다
    const t = await setup()
    await openMenu(t)
    const scrollTo = async (top: number) => {
      listbox()!.scrollTop = top
      act(() => {
        fireEvent.scroll(listbox()!)
      })
      await t.flush()
    }
    // 절반 넘게 보이면 그대로 둔다.
    await scrollTo(15)
    expect(options()[0]).toHaveAttribute('aria-selected', 'true')
    // 굴리다 골라졌을 때는 목록을 되돌려 움직이지 않는다(소수점 자리까지).
    await scrollTo(40.5)
    expect(options()[1]).toHaveAttribute('aria-selected', 'true')
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[1].id)
    expect(listbox()!.scrollTop).toBe(40.5)

    await t.key('ArrowDown')
    await scrollTo(0)
    expect(options()[1]).toHaveAttribute('aria-selected', 'true')
    await t.key('Enter')
    expect(t.mentions()).toEqual(['PAGE-7'])
  })

  it('포인터가 움직이지 않은 mousemove 는 고른 후보를 바꾸지 않는다', async () => {
    const t = await setup()
    await openMenu(t)
    moveMouse(options()[2], 0)
    expect(options()[0]).toHaveAttribute('aria-selected', 'true')
    moveMouse(options()[2], 3)
    expect(options()[2]).toHaveAttribute('aria-selected', 'true')
  })

  it('Enter 로 고르면 멘션 노드가 들어가고 속성이 걷힌다', async () => {
    const t = await setup()
    await openMenu(t)
    await t.key('ArrowDown')
    await t.key('Enter')
    expect(t.mentions()).toEqual(['PAGE-7'])
    await vi.waitFor(() => expectClosed(t.el))
  })
})

describe('노트 @ 멘션 검색 중 (WP-3314)', () => {
  const searching = () => screen.queryByTestId('wiki-mention-searching')
  const status = () => screen.getByTestId('wiki-mention-status')
  const selectedOptions = () => options().filter((o) => o.getAttribute('aria-selected') === 'true')

  it('결과가 오기 전에는 「검색 중…」을 보이고 알리며, 오면 첫 후보를 알린다', async () => {
    const t = await setup(candidates(), { auto: false })
    await t.type('@문')
    await vi.waitFor(() => expect(searching()).toHaveTextContent('검색 중…'))
    expect(screen.queryByTestId('wiki-mention-empty')).toBeNull()
    await vi.waitFor(() => expect(status()).toHaveTextContent('검색 중…'))
    expectClosed(t.el)

    await t.refresh(candidates())
    expect(listbox()).not.toBeNull()
    expect(searching()).toBeNull()
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)
    expect(status()).toHaveTextContent('')
  })

  it('검색이 끝나면 첫 후보부터 고른다', async () => {
    const t = await setup(candidates(), { auto: false })
    await t.type('@문')
    await t.refresh(candidates())
    await t.key('ArrowDown')
    await t.type('서')
    await t.refresh(candidates())
    expect(t.el).toHaveAttribute('aria-activedescendant', options()[0].id)
    expect(options()[0]).toHaveAttribute('aria-selected', 'true')
  })

  it('결과가 없으면 「결과 없음」을 보이고 알린다', async () => {
    const t = await setup(candidates(), { auto: false })
    await t.type('@문')
    await t.refresh([])
    expect(screen.getByTestId('wiki-mention-empty')).toHaveTextContent('결과 없음')
    await vi.waitFor(() => expect(status()).toHaveTextContent('결과 없음'))
    expect(searching()).toBeNull()
  })

  it.each(['Enter', 'ArrowUp', 'ArrowDown'])('검색 중 %s 는 아무것도 하지 않는다', async (k) => {
    const t = await setup(candidates(), { auto: false })
    await t.type('@문')
    // jsdom 은 화살표로 커서를 옮기지 않는다 — 삼켰는지는 돌려받은 값으로 본다.
    expect(await t.key(k)).toBe(false)
    expect(t.mentions()).toEqual([])
    expect(t.editor.state.doc.childCount).toBe(1)
    expect(t.editor.state.doc.textContent).toBe('@문')
    expect(searching()).not.toBeNull()
  })

  it('앞 검색어의 후보가 보이던 중 글자를 더 치고 바로 Enter 를 눌러도 앞 후보가 들어가지 않는다', async () => {
    const t = await setup(candidates(), { auto: false })
    await t.type('@문')
    await t.refresh(candidates())
    await t.type('서')
    expect(searching()).not.toBeNull()
    expect(options()).toHaveLength(3)
    expect(selectedOptions()).toEqual([])
    expectClosed(t.el)

    await t.key('Enter')
    expect(t.mentions()).toEqual([])
    // 눌러도 들어가지 않고, 편집기가 포커스를 잃지 않게 기본 동작을 막는다.
    expect(fireEvent.mouseDown(searching()!)).toBe(false)
    act(() => {
      fireEvent.click(options()[0])
    })
    await t.flush()
    expect(t.mentions()).toEqual([])

    await t.refresh([{ mtype: 'PAGE', id: 11, label: '문서 2' }])
    await t.key('Enter')
    expect(t.mentions()).toEqual(['PAGE-11'])
  })

  it('`@` 만 치면 아무것도 알리지 않고, 검색어를 치면 결과를 알린다', async () => {
    const t = await setup([])
    await t.type('@')
    await vi.waitFor(() => expect(screen.getByTestId('wiki-mention-empty')).toBeInTheDocument())
    await t.flush()
    expect(status()).toBeEmptyDOMElement()

    await t.type('문')
    await vi.waitFor(() => expect(status()).toHaveTextContent('결과 없음'))
  })

  it.each<[string, KeyboardEventInit]>([
    ['ArrowUp', { shiftKey: true }],
    ['ArrowDown', { shiftKey: true }],
    ['ArrowDown', { altKey: true }],
    ['ArrowUp', { metaKey: true }],
    ['ArrowDown', { ctrlKey: true }],
  ])('검색 중 보조 키와 함께 누른 %s %o 는 편집기로 넘긴다', async (k, init) => {
    const t = await setup(candidates(), { auto: false })
    await t.type('@문')
    expect(await t.key(k, init)).toBe(true)
  })

  it.each<KeyboardEventInit>([{ shiftKey: true }, { ctrlKey: true }])('검색 중 %o 와 함께 누른 Enter 는 편집기로 넘긴다', async (init) => {
    const t = await setup(candidates(), { auto: false })
    await t.type('@문')
    await t.key('Enter', init)
    const names: string[] = []
    t.editor.state.doc.descendants((node) => {
      names.push(node.type.name)
    })
    expect(names).toContain('hardBreak')
  })

  it('검색 중 Esc 로 숨기면 결과가 도착해도 되살아나지 않고 Enter 는 줄을 바꾼다', async () => {
    const t = await setup(candidates(), { auto: false })
    await t.type('@문')
    await t.key('Escape')
    await t.refresh(candidates())
    expectClosed(t.el)
    await t.key('Enter')
    expect(t.mentions()).toEqual([])
    expect(t.editor.state.doc.childCount).toBe(2)
  })

  it('쓰다 만 멘션에서 다른 멘션으로 커서를 바로 옮겨도 검색 중에 갇히지 않고 고를 수 있다', async () => {
    const t = await setup(candidates(), { auto: false })
    // WikiEditor 처럼 마지막에 알린 검색어의 결과만 채운다 — 빈 검색어는 찾지 않아 빈 결과다.
    t.ctx.onQueryChange = (q) => {
      t.ctx.resultRef.current = { query: q, items: q ? candidates() : [] }
      t.ctx.refresh.current()
    }
    await t.type('<p>@문</p><p>@서연</p>')
    act(() => {
      t.editor.commands.setTextSelection(3)
    })
    await t.flush()
    expect(options()).toHaveLength(3)
    act(() => {
      t.editor.commands.setTextSelection(t.editor.state.doc.content.size - 1)
    })
    await t.flush()
    expect(searching()).toBeNull()
    expect(options()).toHaveLength(3)
    await t.key('Enter')
    expect(t.mentions()).toEqual(['USER-7'])
  })

  it('한 줄짜리 「검색 중…」을 눌러도 편집기가 포커스를 잃지 않는다', async () => {
    const t = await setup(candidates(), { auto: false })
    await t.type('@문')
    expect(fireEvent.mouseDown(searching()!)).toBe(false)
  })

  it('갱신 알림이 목록이 열리기 전에 끝나도 후보가 보인다(같은 말을 다시 칠 때)', async () => {
    const t = await setup(candidates(), { auto: false })
    t.ctx.onQueryChange = (q) => {
      t.ctx.resultRef.current = { query: q, items: candidates() }
      t.ctx.refresh.current()
    }
    await t.type('@문')
    await vi.waitFor(() => expect(options()).toHaveLength(3))
    expect(searching()).toBeNull()
  })
})
