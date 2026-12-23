// @vitest-environment jsdom
import { wikiSchemaExtensions } from '@smart-workplace/wiki-editor-schema'
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it } from 'vitest'

import { eachTextblock, type LinkRun, linkRunsInTextblock, touchedKey } from './wikiLinkChips'

// 노트 링크 칩 공용 도우미(WP-3234) — 링크 덩어리 모으기·코드 블록 건너뛰기·커서 닿은 자리 키를 실제 노트 스키마 문서로 본다.

const editors: Editor[] = []
function makeEditor(content: string) {
  const editor = new Editor({ extensions: [...wikiSchemaExtensions()], content })
  editors.push(editor)
  return editor
}

/** 본문 전체의 링크 덩어리 — [글자, href]. */
function runsOf(editor: Editor) {
  const runs: LinkRun[] = []
  eachTextblock(editor.state.doc, (block, start) => linkRunsInTextblock(block, start, (run) => runs.push(run)))
  return runs.map((r) => [r.text, r.href, editor.state.doc.textBetween(r.from, r.to)])
}

afterEach(() => {
  editors.splice(0).forEach((e) => e.destroy())
})

describe('linkRunsInTextblock', () => {
  it('굵게로 갈린 같은 링크는 한 덩어리', () => {
    const editor = makeEditor('<p>앞 <a href="https://a.example">가나<strong>다라</strong></a> 뒤</p>')
    expect(runsOf(editor)).toEqual([['가나다라', 'https://a.example', '가나다라']])
  })

  it('다른 href 가 붙어 있으면 두 덩어리', () => {
    const editor = makeEditor('<p><a href="https://a.example">가나</a><a href="https://b.example">다라</a></p>')
    expect(runsOf(editor)).toEqual([
      ['가나', 'https://a.example', '가나'],
      ['다라', 'https://b.example', '다라'],
    ])
  })
})

describe('eachTextblock', () => {
  it('코드 블록은 건너뛴다', () => {
    const editor = makeEditor('<p>문단</p><pre><code>코드</code></pre><ul><li><p>항목</p></li></ul>')
    const texts: string[] = []
    eachTextblock(editor.state.doc, (block) => texts.push(block.textContent))
    expect(texts).toEqual(['문단', '항목'])
  })
})

describe('touchedKey', () => {
  it('보기 전용이면 touchedKey 는 빈 글자', () => {
    const editor = makeEditor('<p>가나다라</p>')
    const state = editor.state.apply(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)))
    const ranges = [{ from: 1, to: 3 }]
    expect(touchedKey(state, ranges, true)).toBe('1-3')
    expect(touchedKey(state, ranges, false)).toBe('')
  })
})
