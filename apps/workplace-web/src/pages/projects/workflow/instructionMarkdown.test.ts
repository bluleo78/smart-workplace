// @vitest-environment jsdom
// 노드 지시 마크다운 왕복·변경 판정 — 위키 스키마를 거쳐도 뜻이 같고, 표기만 다른 글은 변경으로 보지 않는다.

import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'

import { TABLE_ACTION } from '@/components/editor/editorFormatActions'

import { instructionSchemaExtensions, instructionToDoc, instructionToMarkdown, isInstructionChanged, normalizeInstruction } from './instructionMarkdown'

const SAMPLE = [
  '# 제목',
  '',
  '- 항목 하나',
  '- 항목 둘',
  '',
  '| 이름 | 값 |',
  '| --- | --- |',
  '| a | 1 |',
  '',
  '```ts',
  'const x = 1',
  '```',
  '',
  '[링크](https://example.com) 를 본다.',
].join('\n')

describe('normalizeInstruction', () => {
  it('제목·목록·표·코드펜스·링크가 든 글도 뜻(문서 노드 구조)이 같다', () => {
    const before = instructionToDoc(SAMPLE).toJSON()
    const after = instructionToDoc(normalizeInstruction(SAMPLE)).toJSON()
    expect(after).toEqual(before)
  })

  it('멱등이다', () => {
    const once = normalizeInstruction(SAMPLE)
    expect(normalizeInstruction(once)).toBe(once)
  })

  it('끝 개행을 지운다', () => {
    expect(normalizeInstruction('안녕\n\n')).not.toMatch(/\n$/)
  })
})

describe('isInstructionChanged', () => {
  it('표 구분줄 표기만 다르면 변경이 아니다', () => {
    const a = '| 이름 | 값 |\n| --- | --- |\n| a | 1 |'
    const b = '| 이름 | 값 |\n|:---|:---|\n| a | 1 |'
    expect(isInstructionChanged(a, b)).toBe(false)
  })

  it('글자를 바꾸면 변경이다', () => {
    expect(isInstructionChanged('안녕', '안녕하세요')).toBe(true)
  })

  it('빈 문자열과 공백만은 같다', () => {
    expect(isInstructionChanged('', '  \n ')).toBe(false)
  })
})

// 지시는 AI 가 원문 그대로 읽는 글이다 — 코드 밖 꺾쇠 태그·HTML 주석·꺾쇠 자리 표시가 저장 때 지워지거나 &lt; 로 바뀌면 안 된다(WP-2177 리뷰).
describe('꺾쇠·태그·주석 보존', () => {
  const KEEP = [
    'Reply with <answer> tags',
    '<instructions>x</instructions>',
    '<!-- note -->',
    '<노드 이름> 을 채운다',
    'x < y && y > z',
    '<instructions>\n첫 줄\n둘째 줄\n</instructions>',
  ]
  it.each(KEEP)('%s 는 왕복 뒤에도 글자 그대로다', (md) => {
    expect(normalizeInstruction(md)).toBe(md)
  })

  it('태그를 지우면 변경이다 — 정규화가 태그를 같이 지워 못 잡던 것', () => {
    expect(isInstructionChanged('Reply with <answer> tags', 'Reply with tags')).toBe(true)
    expect(isInstructionChanged('<!-- note -->', '')).toBe(true)
  })

  it('목록·인용 안의 꺾쇠도 남는다', () => {
    expect(normalizeInstruction('- <이슈 키> 를 적는다\n- `<code>` 는 코드')).toBe('- <이슈 키> 를 적는다\n- `<code>` 는 코드')
  })
})

// 문단 안 줄바꿈(softbreak)은 공백으로 합치지 않고 줄 그대로 둔다 — 백슬래시 같은 새 글자도 붙이지 않는다.
describe('줄바꿈 보존', () => {
  it('문단 안 줄바꿈이 남는다', () => {
    expect(normalizeInstruction('첫 줄\n둘째 줄\n셋째 줄')).toBe('첫 줄\n둘째 줄\n셋째 줄')
    expect(normalizeInstruction('**굵게**\n다음 줄')).toBe('**굵게**\n다음 줄')
  })

  it('목록 항목 안 줄바꿈은 들여쓴 줄로 남는다', () => {
    expect(normalizeInstruction('- 항목\n  이어지는 줄')).toBe('- 항목\n  이어지는 줄')
  })

  it('줄바꿈만 다른 글은 변경이다', () => {
    expect(isInstructionChanged('a\nb', 'a b')).toBe(true)
  })
})

// 문단 안 줄바꿈(Shift+Enter) 뒤 줄이 블록 표시(setext 밑줄·목록·제목·인용·펜스·표)로 시작해도 다시 열 때 제목·목록·인용으로 읽히지 않는다(WP-2177 리뷰).
describe('줄바꿈 뒤 블록 표시', () => {
  const NEXT = ['---', '===', '- x', '+ x', '* x', '1. x', '2) x', '# x', '###', '> x', '```', '~~~', '-- -', '  - x', '| a |', '-x', '#태그']
  /** 'Result' + 줄바꿈 + next 한 문단. */
  const docWith = (next: string) =>
    instructionToDoc('Result').type.schema.nodeFromJSON({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Result' }, { type: 'hardBreak' }, { type: 'text', text: next }] }],
    })

  it.each(NEXT)('%s 로 시작하는 둘째 줄이 왕복 뒤에도 같은 문단의 같은 글이다', (next) => {
    const doc = docWith(next)
    const md = instructionToMarkdown(doc)
    // 앞 공백은 마크다운이 문단 이어지는 줄에서 지우므로 비교에서 뺀다(블록으로 읽히지 않는지가 요점).
    const expected = docWith(next.trimStart()).toJSON()
    expect(instructionToDoc(md).toJSON()).toEqual(expected)
  })

  it.each(NEXT)('%s 로 시작하는 둘째 줄을 안 고치고 저장하면 변경이 아니고 글도 그대로다', (next) => {
    const md = instructionToMarkdown(docWith(next))
    expect(normalizeInstruction(md)).toBe(md)
    expect(isInstructionChanged(md, normalizeInstruction(md))).toBe(false)
  })

  it('줄바꿈으로 이은 표 머리·구분줄 모양 줄도 표가 되지 않는다', () => {
    const doc = instructionToDoc('Result').type.schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Result' }, { type: 'hardBreak' }, { type: 'text', text: '| a |' }, { type: 'hardBreak' }, { type: 'text', text: '| --- |' }],
        },
      ],
    })
    expect(instructionToDoc(instructionToMarkdown(doc)).toJSON()).toEqual(doc.toJSON())
  })

  it.each(['| --- |', '--|--', ':-: | ---'])('%s 구분줄을 안 고치고 저장하면 변경이 아니고 글도 그대로다', (delim) => {
    const md = instructionToMarkdown(
      instructionToDoc('Result').type.schema.nodeFromJSON({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a | b' }, { type: 'hardBreak' }, { type: 'text', text: delim }] }],
      }),
    )
    expect(instructionToDoc(md).firstChild?.type.name).toBe('paragraph')
    expect(normalizeInstruction(md)).toBe(md)
  })

  it('블록 표시가 아닌 줄은 백슬래시를 붙이지 않는다', () => {
    expect(instructionToMarkdown(docWith('plain'))).toBe('Result\nplain')
    expect(instructionToMarkdown(docWith('-x'))).toBe('Result\n-x')
  })
})

/** 꺾쇠로 싼 조각(<이슈 키>·<n> 등) 목록 — 정렬해 비교한다. */
function angleTokens(s: string): string[] {
  return (s.match(/<[^<>\n]+>/g) ?? []).sort()
}

// AI 주도 개발 흐름 지시 글에서 서식이 다른 조각을 골라 옮긴 고정 예시(WP-2649) — 저장소 사본 대신 쓴다.
const SAMPLE_INSTRUCTIONS: string[] = [
  // ① 표 — 셀에 꺾쇠 자리 표시
  ['| 줄 | 쓸 때 |', '|---|---|', '| `처리 파일: <정의>.yaml (플러그인 <버전>)` | 이 이슈를 처음 맡을 때 한 번 |', '| `이번 하위: <키> (rework)` | 실행 이슈(부모)의 notes 에만 둔다 |', '| `들어온 길:` | `run <runId> path <n>` — 새로 들어온 것을 가른다 |'].join('\n'),
  // ② 제목 + 번호 목록 + 들여쓴 하위 목록
  ['### 절차', '1. **확인** — 열린 PR 이 있으면 결과 `ask` 로 묻는다.', '2. **워크트리** — `MAIN/.claude/worktrees/<이슈 키>-plan` 을 만든다.', '   - 이미 있으면 변경을 버린다.', '   - 개발용 워크트리는 건드리지 않는다.', '3. **넘기기** — 결과 `done`.'].join('\n'),
  // ③ 백틱 코드 안의 꺾쇠
  '브랜치는 `<타입>/<소문자 키>-<n>` 모양이고, 제목은 `<이슈 키> ` 로 시작한다.',
  // ④ example 블록
  ['<example>', '절차: 처리 파일 <정의>.yaml (플러그인 0.1.80) → brainstorming(Skill) → writing-plans(Skill) → 최종 리뷰', '</example>', '', '- PR 을 올리기 전에 <n>·<버전> 같은 자리 표시가 남지 않았는지 본다.'].join('\n'),
  // ⑤ 굵게·「」 인용이 든 문단 여러 줄
  ['**이슈 난이도** — 분류와 넘기기 중 가장 최근에 쓴 `difficulty` 다.', '「판단 기준」처럼 이슈 본문·댓글로 가늠하고,', '두 값 사이에서 애매하면 높은 쪽을 고른다.'].join('\n'),
  // ⑥ 목록 안 화살표
  ['- 질문 → 사람의 답 → 이어서 한다.', '- 결과 `ask` → 확인자 → 서버가 이 노드에 되돌린다.', '- 지금 노드 → 다음 담당 후보(<username>)'].join('\n'),
]

// 대표 지시 글을 왕복해 꺾쇠 자리 표시·글자가 사라지지 않는지 본다.
describe('대표 지시 글 왕복', () => {
  it.each(SAMPLE_INSTRUCTIONS.map((t, i) => [i, t] as const))('%i 번 글의 꺾쇠 조각이 그대로 남고 &lt; 가 생기지 않는다', (_i, t) => {
    const out = normalizeInstruction(t)
    expect(angleTokens(out)).toEqual(angleTokens(t))
    expect(out.includes('&lt;')).toBe(t.includes('&lt;'))
    // 글이 든 줄 수가 같다 — 문단 안 줄이 공백으로 합쳐지지 않는다(빈 줄 개수 정리는 허용).
    const filled = (s: string) => s.split('\n').filter((l) => l.trim() !== '').length
    expect(filled(out)).toBe(filled(t))
  })

  // 편집기가 열고 다시 쓴 글(한 번 왕복)을 그대로 저장해도 고친 것으로 보지 않는다.
  it.each(SAMPLE_INSTRUCTIONS.map((t, i) => [i, t] as const))('%i 번 글을 안 고치고 저장하면 변경이 아니다', (_i, t) => {
    expect(isInstructionChanged(t, normalizeInstruction(t))).toBe(false)
  })
})

// 리뷰 후속(WP-2177) — 표 셀·제목·글자 꺾쇠가 저장 뒤 다시 열어도 같은 글로 남는다.
// 리뷰 재반려(WP-2177) — 자동 링크가 아닌 보통 글의 꺾쇠에는 백슬래시를 붙이지 않는다(AI 가 원문으로 읽는다).
describe('보통 글 꺾쇠는 그대로 남는다', () => {
  it.each(['<Format: JSON> 으로 답한다', '<Step:1 이름> 을 쓴다', 'a < b: c > d', '<노드 이름: x>'])('%s', (t) => {
    expect(normalizeInstruction(t)).toBe(t)
  })

  it('자동 링크로 읽히는 글자는 백슬래시로 글자를 지킨다', () => {
    expect(normalizeInstruction('\\<https://x.y>')).toBe('\\<https://x.y>')
  })

  it('같은 글을 다시 정규화하면 캐시에서 같은 결과를 준다', () => {
    const t = '## 제목\n\n- a\n- b'
    expect(normalizeInstruction(t)).toBe(normalizeInstruction(t))
  })
})

describe('구조 지킴이·글자 이스케이프 왕복', () => {
  // 만든 편집기는 테스트마다 정리한다 — 안 하면 ProseMirror 관찰 타이머가 jsdom 이 내려간 뒤에 돌아 「document is not defined」 미처리 오류가 난다.
  const made: Editor[] = []
  afterEach(() => {
    for (const e of made.splice(0)) e.destroy()
  })
  const make = (content: string) => {
    const e = new Editor({ extensions: instructionSchemaExtensions(), content })
    made.push(e)
    return e
  }
  const md = (e: Editor) => (e.storage as { markdown: { getMarkdown(): string } }).markdown.getMarkdown()
  const TABLE = '| a | b |\n| --- | --- |\n| 1 | 2 |'

  it('표 셀 안에서 문단을 쪼개거나 목록을 만들어도 표가 HTML 로 저장되지 않는다', () => {
    const e = make(TABLE)
    // 두 번째 행 첫 칸 글자 끝에 커서
    let pos = 0
    e.state.doc.descendants((n, p) => {
      if (n.isText && n.text === '1') pos = p + 1
    })
    e.commands.setTextSelection(pos)
    e.commands.splitBlock()
    e.commands.toggleBulletList()
    const out = md(e)
    expect(out).not.toMatch(/<table|<div/)
    expect(out).toContain('| a | b |')
  })

  it('셀 안 줄바꿈은 공백이 되고 [hardBreak] 글자가 남지 않는다', () => {
    const e = make(TABLE)
    let pos = 0
    e.state.doc.descendants((n, p) => {
      if (n.isText && n.text === '1') pos = p + 1
    })
    e.commands.setTextSelection(pos)
    e.commands.setHardBreak()
    e.commands.insertContent('x')
    const out = md(e)
    expect(out).not.toContain('hardBreak')
    // 표 줄은 파이프 표 모양 그대로(줄바꿈으로 갈라지지 않는다)
    for (const line of out.trim().split('\n')) expect(line).toMatch(/^\|.*\|$/)
    expect(out).toContain('x')
  })

  it('표 안에서는 표 넣기가 아무것도 하지 않는다', () => {
    const e = make(TABLE)
    e.commands.setTextSelection(e.state.doc.content.size - 4)
    expect(TABLE_ACTION.run(e)).toBeFalsy()
    expect(md(e)).not.toMatch(/<table/)
  })

  it('제목 안 줄바꿈은 공백이 된다', () => {
    const e = make('### 제목')
    e.commands.setTextSelection(2)
    e.commands.setHardBreak()
    expect(md(e)).toBe('### 제 목')
  })

  it('글자로 친 <@x>·<https://x.y>·&lt; 는 왕복 뒤에도 글자다', () => {
    const e = make('x')
    e.commands.setTextSelection(2)
    e.commands.insertContent([{ type: 'text', text: '<@abc> <https://x.y> &lt; <answer>' }])
    const out = md(e)
    const back = instructionToDoc(out)
    expect(back.textContent).toBe('x<@abc> <https://x.y> &lt; <answer>')
    expect(back.toJSON()).toEqual(instructionToDoc(normalizeInstruction(out)).toJSON())
  })
})
