// @vitest-environment jsdom
import { docToMarkdown, wikiSchemaExtensions } from '@smart-workplace/wiki-editor-schema'
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type PlayableRecordings, setPlayableRecordings, WikiRecordingChips } from './wikiRecordingChips'
import { WikiRevisionDiffHighlight, wikiRevisionDiffKey } from './wikiRevisionPreviewDoc'

// 회의록 근거 링크 칩(WP-3234) — 어느 링크가 칩이 되는지, 언제 누를 수 있는지, 편집 중 커서가 닿으면 원래 글자를 드러내는지,
// 칩이 문서(마크다운)에 들어가지 않는지 브라우저 없이 본다.

const HREF = '/wiki/recordings/7?t=1122'
const LINK = `<p>결정 <a href="${HREF}">▶ 18:42</a> 뒤</p>`

const editors: Editor[] = []
function makeEditor(content: string, editable = false) {
  const editor = new Editor({ extensions: [...wikiSchemaExtensions(), WikiRecordingChips], content, editable })
  editors.push(editor)
  return editor
}

/** 플러그인 view 가 첫 마운트에 마이크로태스크로 다시 고르는 것을 기다린다. */
const settle = () => new Promise<void>((r) => queueMicrotask(() => queueMicrotask(r)))
const find = (editor: Editor, testid: string) => [...editor.view.dom.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)]
const chips = (editor: Editor) => find(editor, 'wiki-recording-chip')
const texts = (editor: Editor) => find(editor, 'wiki-recording-text')

async function playableEditor(content: string, playable: PlayableRecordings = 'unknown', editable = false) {
  const editor = makeEditor(content, editable)
  await settle()
  setPlayableRecordings(editor.view, playable)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach((e) => {
    if (!e.isDestroyed) e.destroy()
  })
})

describe('근거 링크 칩', () => {
  it('근거 링크를 칩으로 그린다', async () => {
    const editor = await playableEditor(LINK, new Set([7]))
    const [chip] = chips(editor)
    expect(chips(editor)).toHaveLength(1)
    expect(chip.textContent).toBe('18:42')
    expect(chip.getAttribute('aria-label')).toBe('녹음 18:42 열기')
    expect(chip.getAttribute('role')).toBe('button')
    expect(chip.tabIndex).toBe(0)
    expect(chip.dataset.wikiRecording).toBe('')
    expect(chip.dataset.recordingId).toBe('7')
    expect(chip.dataset.atMs).toBe('1122000')
    expect(chip.querySelector('svg')).not.toBeNull()
    expect(editor.view.dom.querySelectorAll('[data-wiki-recording-src]')).toHaveLength(1)
  })

  it('링크 글자가 ▶ 뿐이면 시각을 보인다', async () => {
    const editor = await playableEditor(`<p><a href="${HREF}">▶ </a></p>`)
    expect(chips(editor)[0].textContent).toBe('18:42')
  })

  it('주소를 그대로 붙여 넣은 링크는 긴 주소 대신 시각을 보인다', async () => {
    const editor = await playableEditor(`<p><a href="${HREF}">${HREF}</a></p>`)
    expect(chips(editor)[0].textContent).toBe('18:42')
    expect(chips(editor)[0].getAttribute('aria-label')).toBe('녹음 18:42 열기')
  })

  it('Enter·Space 로 누르고, mousedown 은 편집기 선택을 옮기지 않는다', async () => {
    const editor = await playableEditor(LINK)
    const [chip] = chips(editor)
    const click = vi.fn()
    chip.addEventListener('click', click)
    for (const key of ['Enter', ' ', 'a']) chip.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))
    expect(click).toHaveBeenCalledTimes(2)
    const down = new MouseEvent('mousedown', { cancelable: true })
    chip.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
  })

  it.each<[string, PlayableRecordings | null]>([
    ['지워진 녹음은 눌리지 않는 글자', new Set([8])],
    ['공유 화면(기본값)에서는 글자', null],
  ])('%s', async (_name, playable) => {
    const editor = makeEditor(LINK)
    await settle()
    if (playable) setPlayableRecordings(editor.view, playable)
    const [text] = texts(editor)
    expect(chips(editor)).toHaveLength(0)
    expect(text.textContent).toBe('▶ 18:42')
    expect(text.classList.contains('text-muted-foreground')).toBe(true)
    expect(text.hasAttribute('role')).toBe(false)
    expect(text.hasAttribute('tabindex')).toBe(false)
    expect(text.hasAttribute('data-wiki-recording')).toBe(false)
  })

  it('목록을 모르면 누를 수 있다', async () => {
    const editor = await playableEditor(LINK, 'unknown')
    expect(chips(editor)).toHaveLength(1)
    expect(texts(editor)).toHaveLength(0)
  })

  it('누를 수 있는 범위가 바뀌면 다시 그리고, 문서·실행 취소에 남지 않는 거래다', async () => {
    const editor = await playableEditor(LINK, new Set([7]), true)
    const seen: Array<[boolean, unknown]> = []
    editor.on('transaction', ({ transaction: tr }) => seen.push([tr.docChanged, tr.getMeta('addToHistory')]))
    setPlayableRecordings(editor.view, new Set())
    expect(chips(editor)).toHaveLength(0)
    expect(texts(editor)).toHaveLength(1)
    expect(seen).toEqual([[false, false]])
  })

  it.each([
    ['코드 안의 링크는 그대로', `<pre><code>[▶ 18:42](${HREF})</code></pre><p><code><a href="${HREF}">x</a></code></p><p><code>${HREF}</code></p>`],
    ['다른 사이트 주소는 칩이 아니다', '<p><a href="https://example.com/wiki/recordings/7?t=1">▶ 0:01</a></p>'],
  ])('%s', async (_name, content) => {
    const editor = await playableEditor(content)
    expect([...chips(editor), ...texts(editor)].map((e) => e.textContent)).toEqual([])
  })

  it('편집 중 커서가 닿으면 원래 글자', async () => {
    const editor = await playableEditor(LINK, 'unknown', true)
    expect(chips(editor)).toHaveLength(1)
    // 「결정 」 뒤 링크 안쪽 자리
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 6)))
    expect(chips(editor)).toHaveLength(0)
    expect(editor.view.dom.querySelectorAll('[data-wiki-recording-src]')).toHaveLength(0)
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)))
    expect(chips(editor)).toHaveLength(1)
  })

  it.each<[string, PlayableRecordings, typeof chips]>([
    ['흐린 글자가', 'none', texts],
    ['누를 수 있는 칩이', 'unknown', chips],
  ])('판 미리보기에서 지운 글자 표시가 링크에 걸리면 %s 그 표시를 단다', async (_name, playable, shown) => {
    const editor = new Editor({
      extensions: [...wikiSchemaExtensions(), WikiRecordingChips, WikiRevisionDiffHighlight],
      content: LINK,
      editable: false,
    })
    editors.push(editor)
    await settle()
    setPlayableRecordings(editor.view, playable)
    const marked = () => shown(editor)[0].classList.contains('wiki-diff-removed')
    expect(marked()).toBe(false)
    // 「결정 」(1~4) 뒤 「▶ 18:42」 링크 글자 범위
    const [from, to] = [4, 11]
    const removed = (a: number, b: number) =>
      DecorationSet.create(editor.state.doc, [Decoration.inline(a, b, { class: 'wiki-diff-removed' }, { kind: 'removed-text' })])
    editor.view.dispatch(editor.state.tr.setMeta(wikiRevisionDiffKey, removed(from, to)))
    expect(marked()).toBe(true)
    // 이웃 글자(링크 밖)에만 걸린 표시는 옮기지 않는다.
    editor.view.dispatch(editor.state.tr.setMeta(wikiRevisionDiffKey, removed(1, from)))
    expect(marked()).toBe(false)
  })

  it('한글 조합 중에는 칩을 다시 고르지 않고, 조합이 끝나면 고른다', async () => {
    const editor = await playableEditor('<p>앞</p>', 'unknown', true)
    const input = (editor.view as unknown as { input: { composing: boolean } }).input
    input.composing = true
    const { schema } = editor.state
    editor.view.dispatch(editor.state.tr.insert(2, schema.text('▶ 18:42', [schema.marks.link.create({ href: HREF })])))
    // 조합 중인 글자 옆 DOM 을 바꾸지 않게 자리만 옮긴다.
    expect(chips(editor)).toHaveLength(0)

    editor.view.dom.dispatchEvent(new Event('compositionend', { bubbles: true }))
    await vi.waitFor(() => expect(chips(editor)).toHaveLength(1))
    expect(editor.view.composing).toBe(false)
  })

  it('마크다운은 링크 그대로', async () => {
    const editor = await playableEditor(LINK)
    expect(docToMarkdown(editor.state.doc).trim()).toBe(`결정 [▶ 18:42](${HREF}) 뒤`)
  })
})
