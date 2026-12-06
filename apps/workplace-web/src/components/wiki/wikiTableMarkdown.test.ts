// @vitest-environment jsdom
// 표 셀 입력의 마크다운 직렬화(wiki-table-editing 에서 옮김, #755) — 셀에 파이프를 쳐도 셀이 쪼개지지 않고 표가 HTML 로 새지 않는다.
// 실제 키 입력(IME·입력 규칙) 경로는 문서 트랜잭션(insertContentAt)으로 대신한다 — 직렬화가 판정 대상이다.
import { wikiSchemaExtensions } from '@smart-workplace/wiki-editor-schema'
import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'

const TABLE_MD = ['| 항목 | 담당 |', '| --- | --- |', '| API 설계 | 김 |', '| 배포 | 이 |'].join('\n')

let editor: Editor | null = null
afterEach(() => {
  editor?.destroy()
  editor = null
})

/** 문서에서 글자 text 가 끝나는 위치. */
function endOf(ed: Editor, text: string): number {
  let pos = -1
  ed.state.doc.descendants((node, p) => {
    if (node.isText && node.text === text) pos = p + text.length
  })
  expect(pos).toBeGreaterThan(0)
  return pos
}

describe('표 셀 마크다운 직렬화', () => {
  it('셀에 파이프를 넣으면 \\| 로 이스케이프돼 그 행이 3칸으로 어긋나지 않고 HTML 표로도 새지 않는다', () => {
    editor = new Editor({ extensions: wikiSchemaExtensions(), content: TABLE_MD })
    editor.commands.insertContentAt(endOf(editor, '배포'), '|긴급')
    const md = (editor.storage as { markdown: { getMarkdown(): string } }).markdown.getMarkdown()
    const lines = md.split('\n').filter((l) => l.startsWith('|'))
    expect(lines[3]).toBe('| 배포\\|긴급 | 이 |')
    expect(md).not.toContain('<table')
  })
})
