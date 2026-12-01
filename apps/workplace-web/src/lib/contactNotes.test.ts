import { describe, expect, it } from 'vitest'

import { formatContactNotes } from './contactNotes'
import { CONTACT_NOTES_MAX } from './validations/contact'

// 외부 연락처 메모 표시 다듬기(WP-2223) — 상세 패널과 홈 위젯이 같은 규칙을 쓴다.
describe('formatContactNotes', () => {
  it('없거나 공백뿐이면 null', () => {
    expect(formatContactNotes(null)).toBeNull()
    expect(formatContactNotes(undefined)).toBeNull()
    expect(formatContactNotes('  \n\t\n ')).toBeNull()
  })

  it('앞쪽 빈 줄과 끝 공백·빈 줄을 걷고 첫 줄 들여쓰기는 남긴다', () => {
    expect(formatContactNotes('\n  \n    들여쓴 첫 줄\n둘째 줄\n\n  ')).toBe('    들여쓴 첫 줄\n둘째 줄')
  })

  it('기본은 가운데 연속 빈 줄을 그대로 둔다', () => {
    expect(formatContactNotes('a\n\n\n\nb')).toBe('a\n\n\n\nb')
  })

  it('collapseBlankLines 면 연속 빈 줄(공백만 있는 줄 포함)을 빈 줄 하나로 줄인다', () => {
    expect(formatContactNotes('a\n\n \n\t\nb\n\nc', { collapseBlankLines: true })).toBe('a\n\nb\n\nc')
  })

  it('상한을 넘으면 자르고 끝 줄바꿈을 걷은 뒤 말줄임표를 붙인다', () => {
    const head = 'x'.repeat(CONTACT_NOTES_MAX - 1)
    expect(formatContactNotes(`${head}\nyyyy`)).toBe(`${head}…`)
  })

  it('전각 공백만 있는 줄도 빈 줄로 본다(앞쪽 걷기·연속 빈 줄 줄이기)', () => {
    expect(formatContactNotes('　\n \n줄1')).toBe('줄1')
    expect(formatContactNotes('a\n　\n　\n　\nb', { collapseBlankLines: true })).toBe('a\n\nb')
  })

  it('이모지가 상한 경계에 걸리면 반쪽을 남기지 않고 자른다', () => {
    const head = 'x'.repeat(CONTACT_NOTES_MAX - 1)
    expect(formatContactNotes(`${head}😀더`)).toBe(`${head}…`)
  })

  it('상한 이하면 자르지 않는다', () => {
    const exact = 'x'.repeat(CONTACT_NOTES_MAX)
    expect(formatContactNotes(exact)).toBe(exact)
  })
})
