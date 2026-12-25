import { describe, expect, it } from 'vitest'

import { MAX_INDENT_DEPTH, treeIndentPx } from './treeIndent'

describe('treeIndentPx', () => {
  it('상한 깊이까지는 한 단계에 12px 씩 늘어난다', () => {
    expect(MAX_INDENT_DEPTH).toBe(4)
    expect(treeIndentPx(0, 8)).toBe(8)
    expect(treeIndentPx(1, 8)).toBe(20)
    expect(treeIndentPx(4, 8)).toBe(56)
  })
  it('상한을 넘은 깊이는 상한과 같은 여백이다', () => {
    expect(treeIndentPx(5, 8)).toBe(56)
    expect(treeIndentPx(14, 8)).toBe(56)
    expect(treeIndentPx(14, 6)).toBe(54)
  })
  it('한 단계 폭을 바꿔도 상한 깊이는 같다', () => {
    expect(treeIndentPx(2, 16, 16)).toBe(48)
    expect(treeIndentPx(9, 16, 16)).toBe(80)
  })
})
