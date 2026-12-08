// #755 회귀 — 표 셀 안의 파이프(|)가 저장 시 셀 구분자로 새어 셀이 쪼개지는 문제를 고정한다.
// prosemirror-markdown 의 esc 는 ` * \ ~ [ ] _ 만 다루고 |는 손대지 않으며, tiptap-markdown 의
// 표 직렬화기도 별도 처리가 없다. raw HTML 로 새는 것이 아니라 조용히 셀 개수가 바뀌는
// 무음 데이터 변형이라 사용자가 눈치채기 어렵다.
import { Editor } from '@tiptap/core'
import { Table } from '@tiptap/extension-table'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import { TableRow } from '@tiptap/extension-table-row'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from 'tiptap-markdown'
import { describe, expect, it } from 'vitest'

import { WikiImageSchema } from './imageNode'
import { docToMarkdown, markdownToDoc } from './markdown'
import { WikiMarkdownText } from './markdownText'

/** WikiEditor 와 동일한 확장 구성으로 에디터를 만든다. */
function createEditor(content: unknown): Editor {
  return new Editor({
    extensions: [
      StarterKit.configure({ text: false }),
      WikiMarkdownText,
      Markdown,
      WikiImageSchema,
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
    ],
    content: content as string,
  })
}

/** WikiEditor 와 동일한 직렬화 경로로 마크다운을 왕복시킨다. */
function roundtrip(markdown: string): string {
  const editor = createEditor(markdown)
  const out = editor.storage.markdown.getMarkdown()
  editor.destroy()
  return out
}

/** 파이프로 시작하는 줄만 뽑는다(표 본문). */
function tableLines(md: string): string[] {
  return md.split('\n').filter((l) => l.trim().startsWith('|'))
}

describe('표 셀 파이프 이스케이프 (#755)', () => {
  it('셀 안의 |가 이스케이프되어 셀이 쪼개지지 않는다', () => {
    const md = ['| 항목 | 값 |', '| --- | --- |', '| 조건 | a\\|b |'].join('\n')
    const out = roundtrip(md)

    expect(tableLines(out)).toEqual(['| 항목 | 값 |', '| --- | --- |', '| 조건 | a\\|b |'])
    // 재라운드트립해도 백슬래시가 늘어나지 않는다(중복 이스케이프 회귀).
    expect(roundtrip(out)).toBe(out)
  })

  it('헤더 셀의 |도 이스케이프된다', () => {
    const md = ['| a\\|b | 값 |', '| --- | --- |', '| 1 | 2 |'].join('\n')
    expect(tableLines(roundtrip(md))).toEqual(['| a\\|b | 값 |', '| --- | --- |', '| 1 | 2 |'])
  })

  it('표 밖의 |는 이스케이프하지 않는다 — 저장본 가독성을 지킨다', () => {
    expect(roundtrip('a | b')).toBe('a | b')
  })

  it('셀 안의 기존 이스케이프 대상(백슬래시·별표)은 그대로 동작한다', () => {
    const md = ['| a | b |', '| --- | --- |', '| \\*강조아님\\* | \\\\ |'].join('\n')
    const out = roundtrip(md)
    expect(tableLines(out)).toEqual(['| a | b |', '| --- | --- |', '| \\*강조아님\\* | \\\\ |'])
  })

  it('기본 Text 직렬화기의 <,> 처리(escapeHTML)를 그대로 유지한다', () => {
    // Text 직렬화기를 통째로 갈아끼우므로 기존 동작이 함께 사라지지 않는지 고정한다.
    // 마크다운 문자열로 넣으면 markdown-it 이 <b> 를 인라인 HTML 로 먼저 먹으므로 문서 JSON 으로 넣는다.
    const editor = createEditor({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a<b' }] }] })
    const out = editor.storage.markdown.getMarkdown()
    editor.destroy()
    expect(out).toBe('a&lt;b')
  })
})

// WP-2524 — 폭이 있는 이미지는 <img> HTML 로 저장되므로 표 칸 안에서도 | 가 칸을 쪼개지 않아야 한다.
describe('표 칸 안 <img width> 의 파이프 (WP-2524)', () => {
  it('src·alt 의 | 가 있어도 표 구조를 지키고 attrs 가 복원된다', () => {
    const md = ['| a | b |', '| --- | --- |', '| <img src="/a&#124;b.png" alt="x&#124;y" width="50%"> | 2 |'].join('\n')
    const doc = markdownToDoc(md)
    let img: Record<string, unknown> | null = null
    let rows = 0
    let cols = 0
    doc.descendants((n) => {
      if (n.type.name === 'tableRow') {
        rows++
        if (rows === 1) cols = n.childCount
      }
      if (n.type.name === 'image') img = n.attrs
    })
    expect(rows).toBe(2)
    expect(cols).toBe(2)
    expect(img).toMatchObject({ src: '/a|b.png', alt: 'x|y', width: 50 })
    const once = docToMarkdown(doc)
    expect(tableLines(once)).toHaveLength(3)
    expect(docToMarkdown(markdownToDoc(once))).toBe(once)
  })
})

// WP-2524 — 폭 있는 사진의 alt·title 줄바꿈이 표 행을 끊지 않는다(공백 하나로 바뀐다).
/** 둘째 행 첫 칸에 주어진 속성의 사진이 든 표를 직렬화한다 — 문서 모델로 직접 만들어 줄바꿈이 든 attrs 를 넣는다. */
function tableWithImage(attrs: Record<string, unknown>): string {
  const doc = markdownToDoc('| a | b |\n| --- | --- |\n| x | 2 |')
  const schema = doc.type.schema
  const img = schema.nodes.image.create(attrs)
  const cell = schema.nodes.tableCell.create(null, schema.nodes.paragraph.create(null, img))
  const row = doc.firstChild!.firstChild!
  const bad = schema.nodes.doc.create(
    null,
    schema.nodes.table.create(null, [row, schema.nodes.tableRow.create(null, [cell, schema.nodes.tableCell.create(null, schema.nodes.paragraph.create(null, schema.text('2')))])]),
  )
  return docToMarkdown(bad)
}

describe('표 칸 안 <img width> 의 줄바꿈 (WP-2524)', () => {
  it('alt·title 에 줄바꿈이 있어도 표가 3줄 그대로이고 왕복이 안정적이다', () => {
    const once = tableWithImage({ src: '/a.png', alt: '첫째\n둘째\r\n셋째\r넷째', title: '제\n목', width: 50 })
    expect(tableLines(once)).toHaveLength(3)
    expect(once).toContain('alt="첫째 둘째 셋째 넷째"')
    expect(once).toContain('title="제 목"')
    expect(docToMarkdown(markdownToDoc(once))).toBe(once)
  })

  it('폭 없는 사진(마크다운 문법)의 alt·title 줄바꿈도 표 행을 끊지 않는다', () => {
    const once = tableWithImage({ src: '/a.png', alt: '첫째\n둘째\r\n셋째', title: '제\r목' })
    expect(tableLines(once)).toHaveLength(3)
    expect(once).toContain('![첫째 둘째 셋째](/a.png "제 목")')
    expect(docToMarkdown(markdownToDoc(once))).toBe(once)
  })
})
