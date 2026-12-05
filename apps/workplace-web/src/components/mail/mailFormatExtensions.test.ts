// @vitest-environment jsdom
// WP-1524 — 메일 작성기 서식 확장. 글꼴·크기·색·배경이 class 없는 span 하나의 인라인 style 로, 정렬·줄 간격·들여쓰기가
// 문단 style 로 나가는지, 붙여 넣은 목록 밖 서식은 버리는지, 저장 HTML 을 다시 열어도 같은지를 편집기 HTML 로 본다.
import { Editor, type Extensions } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import StarterKit from '@tiptap/starter-kit'
import { afterEach, describe, expect, it } from 'vitest'

import { MailLink } from './mailEditorLink'
import { MAIL_FORMAT_EXTENSIONS, readMailFormatState } from './mailFormatExtensions'
import { mailComposerHtml } from './mailSignatureNode'
import { MAIL_TABLE_EXTENSIONS } from './mailTable'

let editor: Editor | null = null
afterEach(() => {
  editor?.destroy()
  editor = null
})

/** 작성기와 같은 바탕(StarterKit·MailLink)에 메일 서식 확장을 더한 편집기. extra 로 표 확장 등을 더한다. */
const open = (content: string, extra: Extensions = []) => {
  editor = new Editor({ element: document.createElement('div'), extensions: [StarterKit, MailLink, ...MAIL_FORMAT_EXTENSIONS, ...extra], content })
  return editor
}

/** 문서에서 글자 text 가 시작하는 텍스트 위치를 돌려준다(첫 등장 — 글자 블록 단위로 찾는다). */
function textPos(ed: Editor, text: string) {
  let from = -1
  ed.state.doc.descendants((n, pos) => {
    if (from >= 0) return false
    if (!n.isTextblock) return true
    const i = n.textContent.indexOf(text)
    if (i >= 0) from = pos + 1 + i
    return false
  })
  if (from < 0) throw new Error(`no text ${text}`)
  return from
}

/** 문서에서 글자 text 의 범위를 고른다(첫 등장). */
function select(ed: Editor, text: string) {
  const from = textPos(ed, text)
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, from, from + text.length)))
}

const SPAN_STYLE = "font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; font-size: 18px; color: #dc2626; background-color: #fef08a"

describe('메일 서식 확장', () => {
  it('글꼴·크기·글자색·배경색이 span 하나의 인라인 style 로 나간다', () => {
    const ed = open('<p>안녕 하세요</p>')
    select(ed, '안녕')
    ed.commands.setMailFont('malgun')
    ed.commands.setMailFontSize('large')
    ed.commands.setMailColor('#dc2626')
    ed.commands.setMailBackground('#fef08a')
    expect(ed.getHTML()).toContain(`<span style="${SPAN_STYLE}">안녕</span>`)
    // 보내는 본문(작성기의 비활성 문서 직렬화)도 16진값 그대로 — cssText 정규화로 rgb() 가 되지 않는다.
    expect(mailComposerHtml(ed)).toContain(`<span style="${SPAN_STYLE}">안녕</span>`)
  })

  it('정렬·줄 간격·들여쓰기는 문단 style 로 나간다', () => {
    const ed = open('<p>안녕</p>')
    select(ed, '안녕')
    ed.commands.setTextAlign('center')
    ed.commands.setMailLineHeight('1.5')
    ed.commands.indentMail()
    ed.commands.indentMail()
    expect(ed.getHTML()).toMatch(/<p style="[^"]*text-align: center[^"]*">/)
    expect(ed.getHTML()).toContain('line-height: 1.5')
    expect(ed.getHTML()).toContain('margin-left: 80px')
    expect(ed.getHTML()).not.toContain('class=')
  })

  it('커서에서 마지막 글자 서식을 지우면 이어 쓰는 글자에 빈 <span> 이 남지 않는다', () => {
    const ed = open('<p>안녕</p>')
    ed.commands.setTextSelection(ed.state.doc.content.size - 1)
    ed.commands.setMailFontSize('large')
    ed.commands.setMailFontSize('normal')
    ed.commands.insertContent('x')
    expect(ed.getHTML()).toBe('<p>안녕x</p>')
  })

  it('왼쪽 정렬은 선언을 내지 않는다', () => {
    const ed = open('<p style="text-align: center">안녕</p>')
    select(ed, '안녕')
    ed.commands.setTextAlign('left')
    expect(ed.getHTML()).toBe('<p>안녕</p>')
  })

  it('목록 항목 안에서 들여쓰기는 하위 목록으로 내린다', () => {
    const ed = open('<ul><li><p>a</p></li><li><p>b</p></li></ul>')
    select(ed, 'b')
    expect(ed.commands.indentMail()).toBe(true)
    expect(ed.getHTML()).toBe('<ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>')
    expect(ed.getHTML()).not.toContain('margin-left')
    // 내어쓰기는 다시 같은 단의 목록으로 올린다.
    expect(ed.commands.outdentMail()).toBe(true)
    expect(ed.getHTML()).toBe('<ul><li><p>a</p></li><li><p>b</p></li></ul>')
  })

  it('들여쓰기는 7단에서 멈추고 0단에서 내어쓰기는 canOutdent=false', () => {
    const ed = open('<p>안녕</p>')
    select(ed, '안녕')
    expect(readMailFormatState(ed).canOutdent).toBe(false)
    expect(ed.commands.outdentMail()).toBe(false)
    for (let i = 0; i < 7; i++) expect(ed.commands.indentMail()).toBe(true)
    expect(ed.getHTML()).toContain('margin-left: 280px')
    // 8번째는 더 들어가지 않는다.
    expect(ed.commands.indentMail()).toBe(false)
    expect(ed.getHTML()).toContain('margin-left: 280px')
    expect(readMailFormatState(ed).canOutdent).toBe(true)
    for (let i = 0; i < 7; i++) ed.commands.outdentMail()
    expect(ed.getHTML()).toBe('<p>안녕</p>')
    expect(readMailFormatState(ed).canOutdent).toBe(false)
  })

  it('「기본」 글꼴·「보통」 크기·null 색은 그 선언만 지우고 빈 span 을 남기지 않는다', () => {
    const ed = open(`<p><span style="${SPAN_STYLE}">안녕</span></p>`)
    select(ed, '안녕')
    ed.commands.setMailFont('default')
    expect(ed.getHTML()).toBe('<p><span style="font-size: 18px; color: #dc2626; background-color: #fef08a">안녕</span></p>')
    ed.commands.setMailFontSize('normal')
    expect(ed.getHTML()).toBe('<p><span style="color: #dc2626; background-color: #fef08a">안녕</span></p>')
    ed.commands.setMailColor(null)
    expect(ed.getHTML()).toBe('<p><span style="background-color: #fef08a">안녕</span></p>')
    ed.commands.setMailBackground(null)
    expect(ed.getHTML()).toBe('<p>안녕</p>')
  })

  it('getHTML → setContent → getHTML 이 같다(임시저장 다시 열기)', () => {
    const ed = open('<p>안녕 하세요</p><ul><li><p>항목</p></li></ul>')
    select(ed, '안녕')
    ed.commands.setMailFont('malgun')
    ed.commands.setMailFontSize('large')
    ed.commands.setMailColor('#dc2626')
    ed.commands.setMailBackground('#fef08a')
    ed.commands.setTextAlign('right')
    ed.commands.setMailLineHeight('1.15')
    ed.commands.indentMail()
    const first = ed.getHTML()
    expect(first).toContain(`<span style="${SPAN_STYLE}">안녕</span>`)
    ed.commands.setContent(first)
    expect(ed.getHTML()).toBe(first)
  })

  it('붙여 넣은 목록 밖 색·글꼴은 버린다', () => {
    const ed = open('<p></p>')
    ed.commands.setContent('<p><span style="color: rgb(232, 232, 232); font-family: Calibri">x</span></p>')
    expect(ed.getHTML()).toBe('<p>x</p>')
    // 목록 안 값만 남기고 나머지 선언은 버린다(rgb 는 16진으로).
    ed.commands.setContent('<p><span style="color: rgb(220, 38, 38); font-family: Calibri; font-size: 13px">y</span></p>')
    expect(ed.getHTML()).toBe('<p><span style="color: #dc2626">y</span></p>')
    // 문단의 목록 밖 줄 간격·여백도 버린다.
    ed.commands.setContent('<p style="line-height: 1.3; margin-left: 13px">z</p>')
    expect(ed.getHTML()).toBe('<p>z</p>')
  })

  it('서식 지우기는 글자 서식과 문단 정렬·줄 간격·들여쓰기를 지우고 링크·목록은 남긴다', () => {
    const ed = open(
      `<p style="text-align: center; line-height: 2.0; margin-left: 40px"><a href="https://example.com"><strong><em><u><s><span style="${SPAN_STYLE}">링크</span></s></u></em></strong></a></p>` +
        '<ul><li><p><strong>항목</strong></p></li></ul>',
    )
    ed.commands.selectAll()
    ed.commands.clearMailFormat()
    const html = ed.getHTML()
    expect(html).toContain('<a ')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('<ul><li><p>항목</p></li></ul>')
    expect(html).not.toMatch(/<(strong|em|u|s|span)[\s>]/)
    expect(html).not.toContain('style=')
  })

  it('readMailFormatState 가 커서 자리의 값을 돌려준다', () => {
    const ed = open('<p>안녕 하세요</p>')
    expect(readMailFormatState(ed)).toEqual({
      font: 'default',
      size: 'normal',
      color: null,
      background: null,
      align: 'left',
      lineHeight: null,
      canOutdent: false,
    })
    select(ed, '안녕')
    ed.commands.setMailFont('malgun')
    ed.commands.setMailFontSize('large')
    ed.commands.setMailColor('#dc2626')
    ed.commands.setTextAlign('center')
    ed.commands.setMailLineHeight('2.0')
    expect(readMailFormatState(ed)).toMatchObject({
      font: 'malgun',
      size: 'large',
      color: '#dc2626',
      background: null,
      align: 'center',
      lineHeight: '2.0',
    })
  })
})

describe('목록·표 칸 안 글자 서식 (WP-2322)', () => {
  const LI = '<ul><li><p>2025년 귀속</p></li></ul>'
  const applyAll = (ed: Editor) => {
    ed.commands.setMailFont('malgun')
    ed.commands.setMailFontSize('large')
    ed.commands.setMailColor('#dc2626')
    ed.commands.setMailBackground('#fef08a')
  }

  it('글머리 목록 줄에 글꼴·크기·글자색·배경색이 걸린다', () => {
    const ed = open(LI)
    select(ed, '2025년 귀속')
    applyAll(ed)
    expect(ed.getHTML()).toBe('<ul><li><p><span style="' + SPAN_STYLE + '">2025년 귀속</span></p></li></ul>')
  })

  it('일반 줄과 목록 줄을 함께 고르면 두 줄 모두 걸린다', () => {
    const ed = open('<p>일반 줄</p><ul><li><p>목록 줄</p></li></ul>')
    ed.commands.selectAll()
    ed.commands.setMailFontSize('large')
    expect(ed.getHTML()).toContain('<p><span style="font-size: 18px">일반 줄</span></p>')
    expect(ed.getHTML()).toContain('<li><p><span style="font-size: 18px">목록 줄</span></p></li>')
  })

  it('목록 줄 일부만 고르면 그 글자만 걸린다', () => {
    const ed = open('<ul><li><p>가나다라</p></li></ul>')
    select(ed, '나다')
    ed.commands.setMailFontSize('large')
    expect(ed.getHTML()).toContain('<p>가<span style="font-size: 18px">나다</span>라</p>')
  })

  it('번호·중첩 목록 글자에도 걸린다', () => {
    const ed = open('<ol><li><p>번호</p><ul><li><p>중첩</p></li></ul></li></ol>')
    ed.commands.selectAll()
    ed.commands.setMailColor('#dc2626')
    expect(ed.getHTML()).toContain('<span style="color: #dc2626">번호</span>')
    expect(ed.getHTML()).toContain('<span style="color: #dc2626">중첩</span>')
  })

  const TABLE = '<table><tbody><tr><td><p>칸</p></td></tr></tbody></table>'

  it('표 칸 안 글자에도 걸린다', () => {
    const ed = open(TABLE, MAIL_TABLE_EXTENSIONS)
    select(ed, '칸')
    ed.commands.setMailFontSize('large')
    expect(ed.getHTML()).toContain('<span style="font-size: 18px">칸</span>')
  })

  it('인용 안 글자에도 걸린다', () => {
    const ed = open('<blockquote><p>인용</p></blockquote>')
    select(ed, '인용')
    ed.commands.setMailFontSize('large')
    expect(ed.getHTML()).toContain('<blockquote><p><span style="font-size: 18px">인용</span></p></blockquote>')
  })

  // 크게 → 보통으로 되돌리면 서식 없는 처음 본문으로 돌아간다(빈 span 없음). 표는 내보낼 때 표 style 이 붙어 처음 HTML 과 달라 span 이 없는지만 본다.
  it.each<[string, string, Extensions, boolean]>([
    ['목록 줄', LI, [], true],
    ['문단 줄바꿈', '<p>ab<br>cd</p>', [], true],
    ['목록 줄 줄바꿈', '<ul><li><p>ab<br>cd</p></li></ul>', [], true],
    ['표 칸', TABLE, MAIL_TABLE_EXTENSIONS, false],
  ])('%s 크기를 보통으로 되돌리면 빈 span 이 남지 않는다', (_n, html, extra, exact) => {
    const ed = open(html, extra)
    ed.commands.selectAll()
    ed.commands.setMailFontSize('large')
    ed.commands.setMailFontSize('normal')
    expect(ed.getHTML()).not.toContain('<span')
    if (exact) expect(ed.getHTML()).toBe(html)
  })

  it('목록 안 크기 걸린 글자에 색을 더하면 한 span 에 둘 다', () => {
    const ed = open(LI)
    select(ed, '2025년 귀속')
    ed.commands.setMailFontSize('large')
    ed.commands.setMailColor('#dc2626')
    expect(ed.getHTML()).toContain('<span style="font-size: 18px; color: #dc2626">')
  })

  // WP-2383 — 표 여러 칸(CellSelection)을 골라도 모든 칸 문단이 바뀐다.
  describe('표 여러 칸 들여쓰기', () => {
    const GRID = '<table><tbody><tr><td><p>a</p></td><td><p>b</p></td></tr><tr><td><p>c</p></td><td><p>d</p></td></tr></tbody></table>'
    /** 첫 칸~마지막 칸을 CellSelection 으로 고른다. */
    const selectCells = (ed: Editor) => {
      const cells: number[] = []
      ed.state.doc.descendants((n, pos) => {
        if (n.type.name === 'tableCell') cells.push(pos)
      })
      ed.view.dispatch(ed.state.tr.setSelection(CellSelection.create(ed.state.doc, cells[0], cells[cells.length - 1])))
    }
    const indents = (ed: Editor) => (ed.getHTML().match(/margin-left: \d+px/g) ?? []).length

    it('네 칸 모두 들여쓰고 내어쓴다', () => {
      const ed = open(GRID, MAIL_TABLE_EXTENSIONS)
      selectCells(ed)
      expect(ed.commands.indentMail()).toBe(true)
      expect(ed.getHTML().match(/margin-left: 40px/g)).toHaveLength(4)
      expect(ed.commands.outdentMail()).toBe(true)
      expect(indents(ed)).toBe(0)
    })

    it('일부 칸이 이미 최대 단이어도 나머지는 올라가고 true', () => {
      const ed = open(GRID, MAIL_TABLE_EXTENSIONS)
      select(ed, 'a')
      for (let i = 0; i < 7; i++) ed.commands.indentMail()
      selectCells(ed)
      expect(ed.commands.indentMail()).toBe(true)
      expect(ed.getHTML().match(/margin-left: 280px/g)).toHaveLength(1)
      expect(ed.getHTML().match(/margin-left: 40px/g)).toHaveLength(3)
    })
  })
})

describe('표 여러 칸 골라 서식 되돌리기 (WP-2324)', () => {
  /** 글자 위치에서 그 글자가 든 칸 바로 앞(행 안) 위치를 찾는다 — CellSelection 은 칸을 이렇게 받는다. */
  const cellAnchor = (ed: Editor, text: string) => {
    const $ = ed.state.doc.resolve(textPos(ed, text))
    // 글자 위치를 그대로 넣으면 CellSelection 이 표를 찾는 자리에 칸이 놓여 RangeError(Not a table node) 가 난다 —
    // 글자 위치의 부모는 문단, 그 부모가 칸. 칸 바로 앞(행 안) 위치를 쓴다.
    return $.before($.depth - 1)
  }

  it('표 여러 칸을 골라 글자 크기를 되돌리면 빈 <span> 이 남지 않는다', () => {
    const ed = open(
      '<table><tbody><tr><td><p>가</p></td><td><p>나</p></td></tr><tr><td><p>다</p></td><td><p>라</p></td></tr></tbody></table>',
      MAIL_TABLE_EXTENSIONS,
    )
    // 네 칸을 끌어 고른다(CellSelection — selection.from..to 는 첫 범위만 잡는다)
    const $ = (pos: number) => ed.state.doc.resolve(pos)
    ed.view.dispatch(
      ed.state.tr.setSelection(new CellSelection($(cellAnchor(ed, '가')), $(cellAnchor(ed, '라')))),
    )
    ed.commands.setMailFontSize('large')
    // 걸은 칸 모두(네 칸) 에 실제로 크기가 걸렸는지 먼저 본다 — 되돌리기 단언만으로는 마크가 한 번도 안 붙어도 통과하고,
    // toContain 은 첫 칸 하나만 걸려도 통과해 주석(「걸은 칸 모두」)과 달라 개수를 센다
    expect(mailComposerHtml(ed).match(/<span style="font-size: 18px">/g)?.length ?? 0).toBe(4)
    ed.commands.setMailFontSize('normal')
    const 되돌린 = mailComposerHtml(ed)
    // 크기가 실제로 되돌아갔는지 — 빈 마크 정리와 별개인 setMark 단계가 no-op 로 끝나면 18px 채로 남는다
    expect(되돌린).not.toContain('font-size: 18px')
    // 보내는 본문에 style 없는 여는 <span 태그가 하나도 없어야 한다 —
    // 다른 마크를 감싼 빈 span(<span><strong>가</strong></span>) 까지 잡는다(세부 패턴 단언은 이를 포함하므로 두지 않는다)
    expect(되돌린.match(/<span(?![^>]*style)/g) ?? []).toHaveLength(0)
  })
})

// WP-2387 — 표 여러 칸(CellSelection)을 골라 들여쓰기·내어쓰기하면 고른 모든 칸의 목록 항목이 바뀐다.
describe('표 여러 칸 선택의 목록 들여쓰기·내어쓰기 (WP-2387)', () => {
  /** 표의 첫 칸~마지막 칸(헤더 칸 포함)을 CellSelection 으로 고른다 — 이 describe 의 모든 테스트가 쓴다. */
  function selectAllCells(ed: Editor) {
    const cells: number[] = []
    ed.state.doc.descendants((n, pos) => {
      if (n.type.name === 'tableCell' || n.type.name === 'tableHeader') cells.push(pos)
    })
    ed.view.dispatch(ed.state.tr.setSelection(new CellSelection(ed.state.doc.resolve(cells[0]), ed.state.doc.resolve(cells[cells.length - 1]))))
  }

  it('중첩 목록이 든 칸은 부모가 하위를 데리고 한 단만 내려간다', () => {
    const ed = open(
      '<table><tbody><tr><td><ul><li><p>a1</p></li><li><p>a2</p><ul><li><p>b1</p></li><li><p>b2</p></li></ul></li></ul></td><td><p>x</p></td></tr></tbody></table>',
      MAIL_TABLE_EXTENSIONS,
    )
    selectAllCells(ed)
    expect(ed.commands.indentMail()).toBe(true)
    expect(ed.getHTML()).toContain('<li><p>a1</p><ul><li><p>a2</p><ul><li><p>b1</p></li><li><p>b2</p></li></ul></li></ul></li>')
  })

  it('조상 항목이 내려갈 수 없으면(칸의 첫 항목) 그 하위 항목도 건너뛰지 않고 각자 움직인다', () => {
    const ed = open(
      '<table><tbody><tr><td><ul><li><p>a1</p><ul><li><p>b1</p></li><li><p>b2</p></li></ul></li><li><p>a2</p></li></ul></td><td><p>x</p></td></tr></tbody></table>',
      MAIL_TABLE_EXTENSIONS,
    )
    selectAllCells(ed)
    expect(ed.commands.indentMail()).toBe(true)
    const html = ed.getHTML()
    // a1 은 첫 항목이라 못 내려가지만 b2 는 b1 아래로, a2 는 a1 아래로 내려간다.
    expect(html).toContain('<li><p>b1</p><ul><li><p>b2</p></li></ul></li>')
    expect(html).toMatch(/<li><p>a1<\/p><ul>.*<li><p>a2<\/p><\/li><\/ul><\/li>/)
  })

  it('헤더 칸의 목록도 고른 칸으로 센다', () => {
    const ed = open(
      '<table><tbody><tr><th><ul><li><p>h1</p></li><li><p>h2</p></li></ul></th><td><p>x</p></td></tr></tbody></table>',
      MAIL_TABLE_EXTENSIONS,
    )
    selectAllCells(ed)
    expect(ed.commands.indentMail()).toBe(true)
    expect(ed.getHTML()).toContain('<li><p>h1</p><ul><li><p>h2</p></li></ul></li>')
  })

  it('목록 칸과 문단 칸을 함께 고르면 문단 칸도 들여써진다', () => {
    const ed = open('<table><tbody><tr><td><ul><li><p>a1</p></li><li><p>a2</p></li></ul></td><td><p>나</p></td></tr></tbody></table>', MAIL_TABLE_EXTENSIONS)
    selectAllCells(ed)
    expect(ed.commands.indentMail()).toBe(true)
    const html = ed.getHTML()
    expect(html).toContain('<li><p>a1</p><ul><li><p>a2</p></li></ul></li>')
    expect(html).toMatch(/<p style="margin-left: [^"]+">나<\/p>/)
  })

  it('항목이 하나뿐인 목록 칸만 고르면 아무것도 하지 않고 false 다', () => {
    const ed = open('<table><tbody><tr><td><ul><li><p>a1</p></li></ul></td><td><ul><li><p>b1</p></li></ul></td></tr></tbody></table>', MAIL_TABLE_EXTENSIONS)
    selectAllCells(ed)
    const before = ed.getHTML()
    expect(ed.commands.indentMail()).toBe(false)
    expect(ed.getHTML()).toBe(before)
  })

  it('can() 로 물으면 문서를 바꾸지 않고 움직일 수 있는지만 답한다', () => {
    const ed = open('<table><tbody><tr><td><ul><li><p>a1</p></li><li><p>a2</p></li></ul></td><td><p>x</p></td></tr></tbody></table>', MAIL_TABLE_EXTENSIONS)
    selectAllCells(ed)
    const before = ed.getHTML()
    expect(ed.can().indentMail()).toBe(true)
    expect(ed.getHTML()).toBe(before)
  })

  it('항목이 셋이면 둘째·셋째가 모두 첫 항목의 하위가 된다(겹쳐 들어가지 않는다)', () => {
    const ed = open('<table><tbody><tr><td><ul><li><p>a1</p></li><li><p>a2</p></li><li><p>a3</p></li></ul></td><td><p>x</p></td></tr></tbody></table>', MAIL_TABLE_EXTENSIONS)
    selectAllCells(ed)
    expect(ed.commands.indentMail()).toBe(true)
    expect(ed.getHTML()).toContain('<li><p>a1</p><ul><li><p>a2</p></li><li><p>a3</p></li></ul></li>')
  })

  const CELL_HTML =
    '<table><tbody><tr>' +
    '<td><ul><li><p>가1</p></li><li><p>가2</p></li></ul></td>' +
    '<td><ul><li><p>나1</p></li><li><p>나2</p></li></ul></td>' +
    '</tr></tbody></table>'

  it('들여쓰기: 고른 모든 칸의 둘째 항목이 첫 항목의 하위 목록이 된다', () => {
    const ed = open(CELL_HTML, MAIL_TABLE_EXTENSIONS)
    selectAllCells(ed)
    expect(ed.commands.indentMail()).toBe(true)
    const html = ed.getHTML()
    expect(html).toContain('<li><p>가1</p><ul><li><p>가2</p></li></ul></li>')
    expect(html).toContain('<li><p>나1</p><ul><li><p>나2</p></li></ul></li>')
    // 선택은 여전히 여러 칸이다.
    expect(ed.state.selection).toBeInstanceOf(CellSelection)
  })

  it('내어쓰기: 하위 목록이던 항목이 모든 칸에서 한 단 올라온다', () => {
    const ed = open(
      '<table><tbody><tr>' +
        '<td><ul><li><p>가1</p><ul><li><p>가2</p></li></ul></li></ul></td>' +
        '<td><ul><li><p>나1</p><ul><li><p>나2</p></li></ul></li></ul></td>' +
        '</tr></tbody></table>',
      MAIL_TABLE_EXTENSIONS,
    )
    selectAllCells(ed)
    expect(ed.commands.outdentMail()).toBe(true)
    // 항목마다 한 단씩 올라온다(첫 칸·둘째 칸이 같은 결과) — 하위였던 항목은 최상위 항목이 되고 최상위였던 항목은 목록을 벗어난다.
    const html = ed.getHTML()
    expect(html).toContain('<p>가1</p><ul><li><p>가2</p></li></ul>')
    expect(html).toContain('<p>나1</p><ul><li><p>나2</p></li></ul>')
    expect(ed.state.selection).toBeInstanceOf(CellSelection)
  })
  it('ol 이 든 칸도 항목마다 들여쓴다', () => {
    const ed = open(
      '<table><tbody><tr>' +
        '<td><ol><li><p>가1</p></li><li><p>가2</p></li></ol></td>' +
        '<td><ol><li><p>나1</p></li><li><p>나2</p></li></ol></td>' +
        '</tr></tbody></table>',
      MAIL_TABLE_EXTENSIONS,
    )
    selectAllCells(ed)
    expect(ed.commands.indentMail()).toBe(true)
    const html = ed.getHTML()
    // 둘째 항목이 첫 항목 안의 하위 <ol> 이 된다(두 칸 모두).
    expect(html).toContain('<li><p>가1</p><ol><li><p>가2</p></li></ol></li>')
    expect(html).toContain('<li><p>나1</p><ol><li><p>나2</p></li></ol></li>')
  })

  it('목록 없는 칸만 고르면 문단 들여쓰기 경로다', () => {
    const ed = open('<table><tbody><tr><td><p>가</p></td><td><p>나</p></td></tr></tbody></table>', MAIL_TABLE_EXTENSIONS)
    selectAllCells(ed)
    expect(ed.commands.indentMail()).toBe(true)
    // 목록이 생기거나 바뀌지 않는다.
    expect(ed.getHTML()).not.toMatch(/<[uo]l>/)
  })

  it('칸 하나 안의 일반 선택은 기존대로', () => {
    const ed = open(CELL_HTML, MAIL_TABLE_EXTENSIONS)
    select(ed, '가2')
    expect(ed.commands.indentMail()).toBe(true)
    const html = ed.getHTML()
    // 고른 항목만 하위가 되고 다른 칸은 그대로다.
    expect(html).toContain('<li><p>가1</p><ul><li><p>가2</p></li></ul></li>')
    expect(html).toContain('<li><p>나1</p></li><li><p>나2</p></li>')
  })
})
